import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  canonicalizeManifest,
  derivePriceTypes,
  evaluateMemberGate,
  memberTierRank,
  normalizePricing,
  SCRIPT_SANDBOX_LIMITS,
  validateManifest,
  validateScript,
  validateDeclarative,
} from 'meta-plugin-core';
import { decryptValue, encryptValue } from '../config-center/dynamic-config.service';
import { runtimeConfigBool, runtimeConfigValue } from '../config-center/runtime-config';
import { ensurePluginP2Tables } from './plugin-p2-schema';
import { runPluginSandbox } from './plugin-sandbox';

/**
 * 插件中心 P2 业务层（规范 §6.2/§6.3/§11/§12/§13）：L2 脚本沙箱调用、
 * 免费插件市场（上架/审核/签名/吊销/举报侵权/评价/已购库/更新）、
 * P2b 付费生态（开关默认关：买断/按次/会员双通道/抽成结算/会员池/
 * 退款冲正/防刷单）。宿主能力与既有状态经 PluginService 注入（host），
 * 本文件只管 P2 表与规则，不复制 P0/P1 逻辑。
 *
 * 硬原则：价格/抽成/授权全部后端重算不信前端；授权服务端记录为准
 * 防重放（订单幂等键 + 授权表）；付费/脚本代码不下发前端（脚本
 * 加密存储、只在沙箱解密）；主密钥未配时付费开启硬拦截并明示。
 */

const now = () => new Date().toISOString();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const parse = (v: any, fallback: any = {}) => {
  try { return v ? JSON.parse(v) : fallback; } catch { return fallback; }
};
const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);

function configNumber(key: string, fallback: number): number {
  const n = Number(runtimeConfigValue(key));
  return Number.isFinite(n) ? n : fallback;
}

export class PluginP2 {
  constructor(private readonly host: any) {}

  private get db() { return this.host.db; }

  ensureTables() {
    ensurePluginP2Tables(this.db.db ?? this.db);
  }

  // ───────────────────────── 配置与开关 ─────────────────────────

  masterKeyConfigured(): boolean {
    return !!process.env.CONFIG_MASTER_KEY;
  }

  /** 付费开关：canonical plugin_market_paid_enabled（旧 plugin.market_paid_enabled 双读） */
  paidEnabled(): boolean {
    return runtimeConfigBool('plugin_market_paid_enabled', false)
      || runtimeConfigBool('plugin.market_paid_enabled', false);
  }

  marketConfig() {
    const paid = this.paidEnabled();
    const master = this.masterKeyConfigured();
    return {
      plugin_market_paid_enabled: paid,
      paid_enabled: paid,
      master_key_configured: master,
      // §12.4：付费开启前主密钥必须配齐，硬门槛
      paid_ready: paid && master,
      paid_block_reason: !paid
        ? '积分付费通道尚未开通（plugin_market_paid_enabled 默认关）'
        : !master
          ? '主密钥 CONFIG_MASTER_KEY 未配置，付费生态不能开启（硬门槛）'
          : '',
      commission_rate_percent: Math.min(50, Math.max(0, configNumber('plugin_market_commission_rate_percent', 10))),
      settlement_threshold_points: Math.max(1, Math.floor(configNumber('plugin_market_settlement_threshold_points', 1000))),
      refund_window_days: Math.max(1, Math.floor(configNumber('plugin_market_refund_window_days', 7))),
      member_pool_points_monthly: Math.max(0, Math.floor(configNumber('plugin_member_pool_points_monthly', 0))),
    };
  }

  private audit(entry: any) {
    this.host.audit(entry);
  }

  private violation(pluginId: string, ownerType: string, ownerId: string, kind: string, detail: any, authorType = '', authorId = '') {
    try {
      this.db.run(
        `INSERT INTO plugin_violations(id,plugin_id,actor_owner_type,actor_owner_id,author_owner_type,author_owner_id,kind,detail_json,created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        randomUUID(), pluginId, ownerType, ownerId, authorType, authorId, kind,
        JSON.stringify(detail ?? {}), now(),
      );
      this.db.run('UPDATE plugin_market_listings SET violation_count=violation_count+1 WHERE plugin_id=?', pluginId);
    } catch { /* 违规记录失败不拖垮调用 */ }
  }

  // ───────────────────────── 授权（服务端为准） ─────────────────────────

  grants(ownerType: string, ownerId: string, pluginId: string): any[] {
    try {
      return this.db.all(
        `SELECT * FROM plugin_grants WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND status='active'`,
        ownerType, ownerId, pluginId,
      );
    } catch { return []; }
  }

  hasGrant(ownerType: string, ownerId: string, pluginId: string, source: string): boolean {
    const rows = this.grants(ownerType, ownerId, pluginId).filter((g) => g.grant_source === source);
    if (!rows.length) return false;
    if (source === 'trial') return rows.some((g) => !g.expires_at || String(g.expires_at) > now());
    return true;
  }

  recordGrant(
    ownerType: string, ownerId: string, pluginId: string, source: string,
    opts: { version_range?: string; expires_at?: string | null; order_id?: string } = {},
  ) {
    const ts = now();
    this.db.run(
      `INSERT INTO plugin_grants(owner_type,owner_user_id,plugin_id,grant_source,created_at,version_range,expires_at,status,order_id,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id,grant_source) DO UPDATE SET
         status='active', version_range=excluded.version_range,
         expires_at=excluded.expires_at, order_id=excluded.order_id, updated_at=excluded.updated_at`,
      ownerType, ownerId, pluginId, source, ts,
      opts.version_range ?? '', opts.expires_at ?? null, 'active', opts.order_id ?? '', ts,
    );
  }

  /** 会员门槛（含买断优先/试用/按次，§13.2/§13.3） */
  memberGate(manifest: any, ownerType: string, ownerId: string) {
    return evaluateMemberGate({
      pricing: manifest.pricing,
      current_tier: this.host.currentMemberTier(ownerId, ownerType),
      has_buyout_grant: this.hasGrant(ownerType, ownerId, manifest.id, 'buyout'),
      has_trial_grant: this.hasGrant(ownerType, ownerId, manifest.id, 'trial'),
      paid_enabled: this.marketConfig().paid_ready,
    });
  }

  // ───────────────────────── 签名打包 ─────────────────────────

  private signingKey(): { key: string; dev: boolean } {
    const master = process.env.CONFIG_MASTER_KEY;
    if (master) return { key: sha256(`plugin-market-signing:${master}`), dev: false };
    // 开发期回落：明示 dev 签名，生产/付费场景由 paid_ready 硬门槛拦截
    return { key: 'metadream-plugin-market-dev-signing-key', dev: true };
  }

  packageHash(manifest: any, scriptHash: string): string {
    return sha256(`${canonicalizeManifest(manifest)}:${scriptHash ?? ''}`);
  }

  signPackage(pluginId: string, version: string, pkgHash: string): string {
    const { key } = this.signingKey();
    return createHmac('sha256', key).update(`${pluginId}:${version}:${pkgHash}`).digest('hex');
  }

  verifyPackage(row: any): { ok: boolean; message: string } {
    const manifest = parse(row.manifest_json);
    const pkgHash = this.packageHash(manifest, row.script_hash ?? '');
    if (pkgHash !== row.package_hash) {
      return { ok: false, message: '插件包哈希校验失败，内容可能被篡改，已拒绝安装' };
    }
    const expected = this.signPackage(row.plugin_id, row.version, pkgHash);
    const a = Buffer.from(expected);
    const b = Buffer.from(String(row.signature ?? ''));
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { ok: false, message: '插件包签名校验失败，已拒绝安装' };
    }
    return { ok: true, message: '' };
  }

  // ───────────────────────── 内置种子上架 ─────────────────────────

  /** 内置五插件种子上架免费档（§11.7）：幂等，版本不变不重签 */
  seedBuiltinMarket() {
    try {
      this.ensureTables();
      for (const manifest of this.host.manifests.values()) {
        if (manifest.surface === 'admin') continue;
        const pricing = normalizePricing(manifest.pricing);
        const sanitized = this.sanitizeManifest(manifest);
        const ts = now();
        const pkgHash = this.packageHash(sanitized, '');
        const signature = this.signPackage(manifest.id, manifest.version, pkgHash);
        this.db.run(
          `INSERT INTO plugin_market_listings(plugin_id,author_owner_type,author_owner_id,author_id,author_name,
             name,category,type,description,status,current_version,pricing_json,manifest_json,is_builtin,
             published_at,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)
           ON CONFLICT(plugin_id) DO UPDATE SET
             name=excluded.name, category=excluded.category, type=excluded.type,
             description=excluded.description, pricing_json=excluded.pricing_json,
             manifest_json=excluded.manifest_json, current_version=excluded.current_version,
             status=CASE WHEN plugin_market_listings.status IN ('delisted','suspended')
               THEN plugin_market_listings.status ELSE 'approved' END,
             updated_at=excluded.updated_at`,
          manifest.id, 'builtin', '', 'builtin',
          typeof manifest.author === 'string' ? manifest.author : manifest.author?.name ?? '元弈',
          manifest.name, manifest.category ?? 'other', manifest.type ?? 'tool',
          manifest.description ?? '', 'approved', manifest.version,
          JSON.stringify(pricing), JSON.stringify(sanitized), ts, ts, ts,
        );
        this.db.run(
          `INSERT INTO plugin_market_versions(id,plugin_id,version,manifest_json,script_encrypted,script_hash,
             package_hash,signature,status,permissions_json,pricing_json,submitted_at,reviewed_at,reviewer)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(plugin_id,version) DO UPDATE SET
             manifest_json=excluded.manifest_json, package_hash=excluded.package_hash,
             signature=excluded.signature, permissions_json=excluded.permissions_json,
             pricing_json=excluded.pricing_json,
             status=CASE WHEN plugin_market_versions.status='revoked' THEN 'revoked' ELSE 'approved' END`,
          `builtin:${manifest.id}:${manifest.version}`, manifest.id, manifest.version,
          JSON.stringify(sanitized), '', '', pkgHash, signature, 'approved',
          JSON.stringify(manifest.permissions ?? []), JSON.stringify(pricing), ts, ts, 'builtin-seed',
        );
      }
    } catch (e) {
      this.host.logger?.warn?.(`seed builtin market failed: ${(e as Error).message}`);
    }
  }

  /** manifest 下发净化：脚本原文/敏感默认值永不进市场与前端 */
  sanitizeManifest(manifest: any): any {
    const copy = JSON.parse(JSON.stringify(manifest ?? {}));
    delete copy.script_source;
    if (copy.script) { delete copy.script.source; delete copy.script.code; }
    return copy;
  }

  // ───────────────────────── 上架提交与审核 ─────────────────────────

  private complianceScan(manifest: any, scriptSource: string): string[] {
    const errors: string[] = [];
    const text = `${manifest.name ?? ''}\n${manifest.description ?? ''}\n${scriptSource ?? ''}`;
    const secretPatterns: Array<[RegExp, string]> = [
      [/sk-[A-Za-z0-9]{16,}/, '疑似 API Key 明文'],
      [/AKIA[A-Z0-9]{16}/, '疑似云厂商 AccessKey 明文'],
      [/-----BEGIN (RSA |EC )?PRIVATE KEY-----/, '疑似私钥明文'],
      [/(password|secret|api[_-]?key)\s*[:=]\s*['"][^'"]{8,}['"]/i, '疑似硬编码密钥'],
    ];
    for (const [re, label] of secretPatterns) {
      if (re.test(text)) errors.push(`合规专项：包内${label}，请移除后重新提交（密钥由宿主保管注入）`);
    }
    const bannedWords = ['赌博', '刷单', '外挂', '破解会员', '盗版', '代充', '洗钱'];
    for (const w of bannedWords) {
      if (`${manifest.name ?? ''}${manifest.description ?? ''}`.includes(w)) {
        errors.push(`合规专项：名称/描述含违规词「${w}」`);
      }
    }
    const pricing = normalizePricing(manifest.pricing);
    if (pricing.mode === 'buyout' && pricing.points_price != null && pricing.points_price > 100000) {
      errors.push('付费专项：积分买断价超过平台上限 100000');
    }
    if (pricing.mode === 'per_use' && pricing.per_use_points != null && pricing.per_use_points > 1000) {
      errors.push('付费专项：按次单价超过平台上限 1000');
    }
    if ((pricing.trial_days ?? 0) > 30) errors.push('付费专项：试用天数上限 30 天');
    if (scriptSource && Buffer.byteLength(scriptSource) > SCRIPT_SANDBOX_LIMITS.source_bytes_max) {
      errors.push('脚本原文超过 256KB 上限');
    }
    return errors;
  }

  /**
   * 上架提交：作者本人自制插件（L1/L2）提交审核。
   * 自动校验：manifest 合规/basic≤5（validateManifest 内）/权限一致
   * （declarative/script 校验器）/合规专项；通过进人工审核队列，
   * 平台签名在审核通过时打包（§6.3）。
   */
  async submitToMarket(ownerType: string, ownerId: string, pluginId: string, body: any = {}) {
    this.ensureTables();
    // 作者封禁梯度（§12.2）：暂停/封禁期内不得上架
    const account = this.db.get(
      'SELECT * FROM plugin_author_accounts WHERE author_owner_type=? AND author_owner_id=?',
      ownerType, ownerId,
    );
    if (account?.market_suspended_until && String(account.market_suspended_until) > now()) {
      return { ok: false as const, code: 'author_suspended', message: `作者市场权限暂停至 ${account.market_suspended_until}，暂不能上架`, errors: [] as string[] };
    }
    // 支持一站式提交：body 带 manifest（+script_source）先导入自制再上架
    if (body?.manifest) {
      const imported = await this.host.importCustomManifest(body, ownerId, ownerType);
      if (!imported.ok) return { ok: false as const, code: 'import_failed', message: imported.errors.join('；'), errors: imported.errors };
      pluginId = body.manifest.id;
    }
    const row = this.host.customRow(pluginId, ownerId, ownerType);
    if (!row) {
      return { ok: false as const, code: 'not_found', message: '只能上架本人自制插件，请先导入自制插件', errors: [] as string[] };
    }
    if (row.source_kind === 'market') {
      return { ok: false as const, code: 'not_author', message: '市场安装的插件不能转上架（作者权利归原作者）', errors: [] as string[] };
    }
    const manifest = this.sanitizeManifest(body?.pricing && typeof body.pricing === 'object'
      ? { ...parse(row.manifest_json), pricing: body.pricing } : parse(row.manifest_json));
    const existingListing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (existingListing && !(existingListing.author_owner_type === ownerType && existingListing.author_owner_id === ownerId)) {
      return { ok: false as const, code: 'id_taken', message: '该插件 id 已被其他作者上架，请换命名空间', errors: [] as string[] };
    }
    // 脚本原文：加密存储只在沙箱解密，提交时复制密文进版本表，不回传
    let scriptEncrypted = '';
    let scriptHash = '';
    let scriptPlainForScan = '';
    if (manifest.entry?.kind === 'script') {
      const scriptRow = this.db.get(
        'SELECT * FROM plugin_scripts WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
        ownerType, ownerId, pluginId,
      );
      if (!scriptRow) {
        return { ok: false as const, code: 'script_missing', message: '脚本插件缺脚本原文，请重新导入并提供 script_source', errors: [] as string[] };
      }
      scriptEncrypted = scriptRow.source_encrypted;
      scriptHash = scriptRow.source_hash;
      try { scriptPlainForScan = decryptValue(scriptEncrypted); } catch { scriptPlainForScan = ''; }
    }

    const errors: string[] = [];
    errors.push(...validateManifest(manifest).errors);
    if (manifest.entry?.kind === 'declarative') {
      errors.push(...validateDeclarative(manifest, this.host.systemCapabilities()));
    } else if (manifest.entry?.kind === 'script') {
      errors.push(...validateScript(manifest, this.host.systemCapabilities()));
    } else {
      errors.push('市场只接受自制声明式（L1）或脚本（L2）插件上架');
    }
    errors.push(...this.complianceScan(manifest, scriptPlainForScan));
    // 权限一致性补充：声明能力所需权限必须在 permissions 声明（校验器已查，
    // 这里再查 pricing 与描述一致：付费插件描述不得宣称完全免费）
    const pricing = normalizePricing(manifest.pricing);
    if (pricing.mode !== 'free' && /完全免费|永久免费/.test(String(manifest.description ?? ''))) {
      errors.push('付费专项：定价为积分插件但描述宣称完全免费，定价与描述不一致');
    }

    const ts = now();
    const versionId = randomUUID();
    const pkgHash = this.packageHash(manifest, scriptHash);
    const autoRejected = errors.length > 0;
    this.db.run(
      `INSERT INTO plugin_market_versions(id,plugin_id,version,manifest_json,script_encrypted,script_hash,
         package_hash,signature,status,permissions_json,pricing_json,review_note,
         submitted_by_owner_type,submitted_by_owner_id,submitted_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(plugin_id,version) DO UPDATE SET
         manifest_json=excluded.manifest_json, script_encrypted=excluded.script_encrypted,
         script_hash=excluded.script_hash, package_hash=excluded.package_hash,
         status=excluded.status, permissions_json=excluded.permissions_json,
         pricing_json=excluded.pricing_json, review_note=excluded.review_note,
         submitted_at=excluded.submitted_at`,
      versionId, pluginId, manifest.version, JSON.stringify(manifest),
      scriptEncrypted, scriptHash, pkgHash, '',
      autoRejected ? 'rejected' : 'pending_review',
      JSON.stringify(manifest.permissions ?? []), JSON.stringify(pricing),
      autoRejected ? errors.join('；') : '',
      ownerType, ownerId, ts,
    );
    if (!existingListing) {
      this.db.run(
        `INSERT INTO plugin_market_listings(plugin_id,author_owner_type,author_owner_id,author_id,author_name,
           name,category,type,description,status,current_version,pricing_json,manifest_json,is_builtin,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
        pluginId, ownerType, ownerId, row.author_id, row.author_name,
        manifest.name, manifest.category ?? 'other', manifest.type ?? 'tool',
        manifest.description ?? '', autoRejected ? 'rejected' : 'pending_review',
        '', JSON.stringify(pricing), JSON.stringify(manifest), ts, ts,
      );
    } else if (existingListing.status !== 'approved') {
      this.db.run(
        `UPDATE plugin_market_listings SET status=?, name=?, category=?, type=?, description=?,
           pricing_json=?, manifest_json=?, updated_at=? WHERE plugin_id=?`,
        autoRejected ? 'rejected' : 'pending_review',
        manifest.name, manifest.category ?? 'other', manifest.type ?? 'tool',
        manifest.description ?? '', JSON.stringify(pricing), JSON.stringify(manifest), ts, pluginId,
      );
    }
    this.audit({
      plugin_id: pluginId, action: 'market_submit', ok: !autoRejected,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      author_owner_type: ownerType, author_owner_id: ownerId,
      detail: { version: manifest.version, auto_rejected: autoRejected, errors: errors.slice(0, 5) },
    });
    if (autoRejected) {
      return { ok: false as const, code: 'review_auto_rejected', message: `上架自动校验未通过：${errors.join('；')}`, errors };
    }
    return {
      ok: true as const,
      message: '已提交审核，通过后平台签名上架',
      listing: this.marketDetail(ownerType, ownerId, pluginId, { include_unapproved_for_author: true }),
    };
  }

  mySubmissions(ownerType: string, ownerId: string) {
    this.ensureTables();
    const listings = this.db.all(
      'SELECT * FROM plugin_market_listings WHERE author_owner_type=? AND author_owner_id=? ORDER BY updated_at DESC',
      ownerType, ownerId,
    );
    return listings.map((l: any) => ({
      ...this.listingView(l, ownerType, ownerId),
      versions: this.db.all(
        'SELECT id,plugin_id,version,status,review_note,submitted_at,reviewed_at FROM plugin_market_versions WHERE plugin_id=? ORDER BY submitted_at DESC',
        l.plugin_id,
      ),
    }));
  }

  reviewQueue() {
    this.ensureTables();
    const rows = this.db.all(
      `SELECT v.*, l.name, l.author_name, l.status AS listing_status
       FROM plugin_market_versions v JOIN plugin_market_listings l ON l.plugin_id=v.plugin_id
       WHERE v.status='pending_review' ORDER BY v.submitted_at ASC`,
    );
    return rows.map((r: any) => ({
      version_id: r.id, plugin_id: r.plugin_id, version: r.version, name: r.name,
      author_name: r.author_name, listing_status: r.listing_status,
      manifest: this.sanitizeManifest(parse(r.manifest_json)),
      pricing: parse(r.pricing_json), price_types: derivePriceTypes(parse(r.pricing_json)),
      permissions_declared: parse(r.permissions_json, []),
      has_script: !!r.script_hash,
      submitted_at: r.submitted_at,
    }));
  }

  /** 审核通过=平台签名打包上架；驳回记原因。新增权限版本同样走此复审。 */
  reviewVersion(adminId: string, versionId: string, decision: string, note = '') {
    this.ensureTables();
    const row = this.db.get('SELECT * FROM plugin_market_versions WHERE id=?', versionId)
      ?? this.db.get(
        `SELECT * FROM plugin_market_versions WHERE plugin_id=? AND status='pending_review' ORDER BY submitted_at DESC LIMIT 1`,
        versionId,
      );
    if (!row) return { ok: false as const, message: '待审版本不存在' };
    if (row.status !== 'pending_review') return { ok: false as const, message: `该版本状态为 ${row.status}，不能重复审核` };
    const ts = now();
    if (decision !== 'approve') {
      this.db.run(
        "UPDATE plugin_market_versions SET status='rejected', review_note=?, reviewed_at=?, reviewer=? WHERE id=?",
        note || '审核驳回', ts, adminId, row.id,
      );
      const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', row.plugin_id);
      if (listing && listing.status === 'pending_review') {
        this.db.run("UPDATE plugin_market_listings SET status='rejected', updated_at=? WHERE plugin_id=?", ts, row.plugin_id);
      }
      this.audit({
        plugin_id: row.plugin_id, action: 'market_review', ok: false,
        actor_owner_type: 'admin', actor_owner_id: adminId,
        detail: { version: row.version, decision: 'reject', note },
      });
      return { ok: true as const, message: '已驳回', version_id: row.id, status: 'rejected' };
    }
    const manifest = parse(row.manifest_json);
    const pkgHash = this.packageHash(manifest, row.script_hash ?? '');
    const signature = this.signPackage(row.plugin_id, row.version, pkgHash);
    this.db.run(
      "UPDATE plugin_market_versions SET status='superseded' WHERE plugin_id=? AND status='approved'",
      row.plugin_id,
    );
    this.db.run(
      `UPDATE plugin_market_versions SET status='approved', package_hash=?, signature=?,
         review_note=?, reviewed_at=?, reviewer=? WHERE id=?`,
      pkgHash, signature, note, ts, adminId, row.id,
    );
    this.db.run(
      `UPDATE plugin_market_listings SET status='approved', current_version=?, pricing_json=?,
         manifest_json=?, name=?, category=?, type=?, description=?,
         published_at=COALESCE(published_at, ?), updated_at=? WHERE plugin_id=?`,
      row.version, row.pricing_json, row.manifest_json,
      manifest.name, manifest.category ?? 'other', manifest.type ?? 'tool',
      manifest.description ?? '', ts, ts, row.plugin_id,
    );
    this.db.run(
      "UPDATE plugin_custom_manifests SET review_status='approved' WHERE plugin_id=? AND owner_type=? AND owner_user_id=?",
      row.plugin_id, row.submitted_by_owner_type, row.submitted_by_owner_id,
    );
    this.audit({
      plugin_id: row.plugin_id, action: 'market_review', ok: true,
      actor_owner_type: 'admin', actor_owner_id: adminId,
      author_owner_type: row.submitted_by_owner_type, author_owner_id: row.submitted_by_owner_id,
      detail: { version: row.version, decision: 'approve', package_hash: pkgHash },
    });
    return { ok: true as const, message: '审核通过，已平台签名上架', version_id: row.id, status: 'approved', package_hash: pkgHash };
  }

  /** 版本吊销（§12.3）：已装该版本强制停用并明示，引导升级/卸载 */
  revokeVersion(adminId: string, pluginId: string, version: string, reason = '') {
    this.ensureTables();
    const row = this.db.get(
      'SELECT * FROM plugin_market_versions WHERE plugin_id=? AND version=?', pluginId, version,
    );
    if (!row) return { ok: false as const, message: '版本不存在' };
    const ts = now();
    this.db.run(
      "UPDATE plugin_market_versions SET status='revoked', review_note=?, reviewed_at=?, reviewer=? WHERE id=?",
      reason || '平台吊销该版本', ts, adminId, row.id,
    );
    const installs = this.db.all(
      "SELECT * FROM plugin_market_installs WHERE plugin_id=? AND version=? AND status='installed'",
      pluginId, version,
    );
    for (const inst of installs) {
      this.db.run(
        "UPDATE plugin_market_installs SET status='revoked', updated_at=? WHERE owner_type=? AND owner_user_id=? AND plugin_id=?",
        ts, inst.owner_type, inst.owner_user_id, pluginId,
      );
      this.db.run(
        'UPDATE plugin_user_state SET enabled=0, updated_at=? WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
        ts, inst.owner_type, inst.owner_user_id, pluginId,
      );
      this.audit({
        plugin_id: pluginId, action: 'version_revoked', ok: false,
        actor_owner_type: 'admin', actor_owner_id: adminId,
        detail: { version, reason, affected_owner_type: inst.owner_type },
      });
    }
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (listing?.current_version === version) {
      this.db.run(
        "UPDATE plugin_market_listings SET status='suspended', updated_at=? WHERE plugin_id=?",
        ts, pluginId,
      );
    }
    return { ok: true as const, message: `版本 ${version} 已吊销，${installs.length} 个已装用户已停用该版本`, affected_installs: installs.length };
  }

  /** 管理端下架/恢复（违规下架触发已购退款在 decideReport/ban 路径） */
  setListingStatus(adminId: string, pluginId: string, status: string, reason = '') {
    this.ensureTables();
    if (!['approved', 'suspended', 'delisted'].includes(status)) {
      return { ok: false as const, message: 'status 只允许 approved/suspended/delisted' };
    }
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (!listing) return { ok: false as const, message: '市场上架记录不存在' };
    this.db.run(
      'UPDATE plugin_market_listings SET status=?, revenue_frozen=?, updated_at=? WHERE plugin_id=?',
      status, status === 'approved' ? 0 : 1, now(), pluginId,
    );
    this.audit({
      plugin_id: pluginId, action: 'market_listing_status', ok: status === 'approved',
      actor_owner_type: 'admin', actor_owner_id: adminId,
      author_owner_type: listing.author_owner_type, author_owner_id: listing.author_owner_id,
      detail: { status, reason },
    });
    let refunded = 0;
    if (status === 'delisted') refunded = this.autoRefundDelisted(pluginId, reason || '平台下架');
    return { ok: true as const, message: `市场状态已改为 ${status}`, status, auto_refunded_orders: refunded };
  }

  // ───────────────────────── 市场浏览/详情/安装 ─────────────────────────

  private listingStats(pluginId: string) {
    const installs = this.db.get(
      "SELECT COUNT(*) AS n FROM plugin_market_installs WHERE plugin_id=? AND status IN ('installed','revoked')",
      pluginId,
    );
    const rating = this.db.get(
      'SELECT AVG(rating) AS avg, COUNT(*) AS n FROM plugin_market_ratings WHERE plugin_id=?',
      pluginId,
    );
    return {
      install_count: Number(installs?.n ?? 0),
      rating_avg: rating?.n ? Math.round(Number(rating.avg) * 10) / 10 : null,
      rating_count: Number(rating?.n ?? 0),
    };
  }

  private myMarketState(ownerType: string, ownerId: string, listing: any) {
    if (!ownerId) return null;
    const install = this.db.get(
      'SELECT * FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
      ownerType, ownerId, listing.plugin_id,
    );
    const manifest = parse(listing.manifest_json);
    const gate = this.memberGate(manifest, ownerType, ownerId);
    const updateAvailable = !!install && install.status === 'installed'
      && listing.current_version && install.version !== listing.current_version;
    let addedPermissions: string[] = [];
    if (updateAvailable) {
      const oldRow = this.host.customRow(listing.plugin_id, ownerId, ownerType);
      const oldManifest = oldRow ? parse(oldRow.manifest_json) : null;
      const oldPerms = new Set((oldManifest?.permissions ?? []).map((p: any) => p.key));
      addedPermissions = (manifest.permissions ?? []).map((p: any) => p.key).filter((k: string) => !oldPerms.has(k));
    }
    // owned 以真实授权记录为准：免费/会员达标只是可装资格（gate.allowed），
    // 不能冒充已购，否则商品页主按钮永远是「去配置」走不到免费安装确认。
    const grantRows = this.grants(ownerType, ownerId, listing.plugin_id);
    const priority: Record<string, number> = { buyout: 5, member: 4, trial: 3, per_use: 2, free: 1 };
    const topGrant = [...grantRows].sort(
      (x: any, y: any) => (priority[y.grant_source] ?? 0) - (priority[x.grant_source] ?? 0))[0];
    return {
      installed: !!install && install.status === 'installed',
      installed_version: install?.version ?? null,
      install_status: install?.status ?? null,
      update_available: updateAvailable,
      added_permissions: addedPermissions,
      update_requires_confirmation: updateAvailable && addedPermissions.length > 0,
      owned: grantRows.length > 0,
      grant_source: topGrant?.grant_source ?? null,
      member_gate: gate,
    };
  }

  listingView(listing: any, ownerType = 'user', ownerId = '') {
    const manifest = this.sanitizeManifest(parse(listing.manifest_json));
    const pricing = normalizePricing(parse(listing.pricing_json));
    return {
      plugin_id: listing.plugin_id,
      id: listing.plugin_id,
      name: listing.name,
      description: listing.description,
      category: listing.category,
      type: listing.type,
      author: {
        author_id: listing.author_id,
        display_name: listing.author_name,
        verified: !!listing.is_builtin,
        source: listing.is_builtin ? 'builtin' : 'market',
      },
      is_builtin: !!listing.is_builtin,
      status: listing.status,
      review_status: listing.status === 'approved' ? 'approved' : listing.status,
      review_label: listing.status === 'approved' ? '已审核' : listing.status,
      current_version: listing.current_version,
      version: listing.current_version,
      pricing,
      price_types: derivePriceTypes(pricing),
      permissions_declared: manifest.permissions ?? [],
      config_schema: manifest.config_schema ?? [],
      capabilities: manifest.capabilities ?? [],
      entry: manifest.entry ?? null,
      icon: manifest.icon ?? null,
      summary: String(listing.description ?? '').split(/[。\n]/)[0] ?? '',
      author_name: listing.author_name,
      reviewed: listing.status === 'approved',
      trust_label: listing.status === 'approved'
        ? (derivePriceTypes(pricing).includes('points') ? '已审核 · 付费' : '已审核') : undefined,
      runtime_kind: manifest.entry?.kind === 'script' ? 'script' : listing.is_builtin ? 'builtin' : 'declarative',
      sandbox_limits: manifest.script ? {
        timeout_ms: manifest.script.timeout_ms ?? null, memory_mb: manifest.script.memory_mb ?? null,
        credits_cap_per_run: manifest.script.credits_cap_per_run ?? null,
        credits_cap_per_day: manifest.script.credits_cap_per_day ?? null,
        network_domains: manifest.script.network_domains ?? [],
      } : null,
      latest_version: listing.current_version || null,
      listed_at: listing.published_at,
      published_at: listing.published_at,
      created_at: listing.created_at,
      updated_at: listing.updated_at,
      ...this.listingStats(listing.plugin_id),
      ...(() => { const st = ownerId ? this.myMarketState(ownerType, ownerId, listing) : null;
        return { my_state: st, installed: !!st?.installed, installed_version: st?.installed_version ?? null,
          owned: !!st?.owned, grant_source: st?.grant_source ?? null,
          upgradable: !!st?.update_available }; })(),
    };
  }

  marketList(ownerType: string, ownerId: string, query: any = {}) {
    this.ensureTables();
    this.seedBuiltinMarket();
    const q = String(query.q ?? '').trim().toLowerCase();
    const category = String(query.category ?? '').trim();
    const type = String(query.type ?? '').trim();
    const priceType = String(query.price_type ?? '').trim();
    const sort = String(query.sort ?? 'installs');
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit ?? 50)) || 50));
    const offset = Math.max(0, Math.floor(Number(query.offset ?? 0)) || 0);
    let rows = this.db.all(
      "SELECT * FROM plugin_market_listings WHERE status='approved'",
    );
    rows = rows.filter((l: any) => {
      if (category && l.category !== category) return false;
      if (type && l.type !== type) return false;
      if (priceType) {
        const types = derivePriceTypes(normalizePricing(parse(l.pricing_json)));
        if (!types.includes(priceType as any)) return false;
      }
      if (q && !`${l.plugin_id} ${l.name} ${l.description} ${l.author_name} ${l.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const views = rows.map((l: any) => this.listingView(l, ownerType, ownerId));
    views.sort((a: any, b: any) => {
      if (sort === 'rating') return (b.rating_avg ?? 0) - (a.rating_avg ?? 0) || b.rating_count - a.rating_count;
      if (sort === 'new') return String(b.published_at ?? '').localeCompare(String(a.published_at ?? ''));
      return b.install_count - a.install_count || String(b.published_at ?? '').localeCompare(String(a.published_at ?? ''));
    });
    const categories = [...new Set(rows.map((l: any) => l.category))];
    return {
      items: views.slice(offset, offset + limit),
      total: views.length,
      categories,
      market_config: this.marketConfig(),
    };
  }

  marketDetail(ownerType: string, ownerId: string, pluginId: string, opts: any = {}) {
    this.ensureTables();
    this.seedBuiltinMarket();
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (!listing) return null;
    const isAuthor = listing.author_owner_type === ownerType && listing.author_owner_id === ownerId;
    if (listing.status !== 'approved' && !isAuthor && !opts.include_unapproved_for_author) return null;
    const versions = this.db.all(
      `SELECT version,status,review_note,submitted_at,reviewed_at,package_hash
       FROM plugin_market_versions WHERE plugin_id=? ORDER BY submitted_at DESC`,
      pluginId,
    );
    const ratings = this.db.all(
      `SELECT rating,comment,created_at,updated_at,owner_type,owner_user_id FROM plugin_market_ratings
       WHERE plugin_id=? ORDER BY updated_at DESC LIMIT 50`,
      pluginId,
    ).map((r: any) => ({
      // 评价对外不回传评价者 owner id；id 用哈希派生供前端列表 key
      id: `rating_${sha256(`${pluginId}:${r.owner_type}:${r.owner_user_id}`).slice(0, 16)}`,
      plugin_id: pluginId, rating: r.rating, comment: r.comment, content: r.comment,
      author_label: '已安装用户', created_at: r.created_at, updated_at: r.updated_at,
      mine: r.owner_type === ownerType && r.owner_user_id === ownerId,
      is_mine: r.owner_type === ownerType && r.owner_user_id === ownerId,
    }));
    return {
      ...this.listingView(listing, ownerType, ownerId),
      manifest: this.sanitizeManifest(parse(listing.manifest_json)),
      // 前端契约别名：released_at/revoked（changelog 后端未存，不假造）
      versions: versions.map((v: any) => ({
        ...v, released_at: v.reviewed_at ?? v.submitted_at ?? null,
        revoked: v.status === 'revoked',
      })),
      ratings,
      reviews: ratings,
      market_config: this.marketConfig(),
    };
  }

  /**
   * 市场安装：签名校验 + 授权校验（免费/会员/买断/试用/按次）+
   * 更新新增权限复审后用户确认。安装只落 manifest 副本（不含脚本原文），
   * 配置仍只在插件中心详情（单入口 §4.1）。
   */
  async installFromMarket(ownerType: string, ownerId: string, pluginId: string, body: any = {}) {
    this.ensureTables();
    this.seedBuiltinMarket();
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (!listing || listing.status !== 'approved') {
      return { ok: false as const, code: 'not_listed', message: '插件未上架或已下架，不能安装' };
    }
    const versionRow = this.db.get(
      "SELECT * FROM plugin_market_versions WHERE plugin_id=? AND version=? AND status='approved'",
      pluginId, listing.current_version,
    );
    if (!versionRow) return { ok: false as const, code: 'version_revoked', message: '当前版本已被吊销或未审核通过，不能安装' };
    const verify = this.verifyPackage(versionRow);
    if (!verify.ok) {
      this.violation(pluginId, ownerType, ownerId, 'package_verify_failed', { version: versionRow.version });
      return { ok: false as const, code: 'package_invalid', message: verify.message };
    }
    const manifest = this.sanitizeManifest(parse(versionRow.manifest_json));
    const pricing = normalizePricing(manifest.pricing);
    const gate = this.memberGate(manifest, ownerType, ownerId);
    const isAuthor = listing.author_owner_type === ownerType && listing.author_owner_id === ownerId;
    if (!gate.allowed && !isAuthor) {
      return {
        ok: false as const, code: 'not_owned',
        message: gate.guidance.message, member_gate: gate, price_types: gate.price_types,
      };
    }
    // 更新新增权限：必须用户确认（复审已在审核环节，确认在安装环节）
    const existingInstall = this.db.get(
      'SELECT * FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
      ownerType, ownerId, pluginId,
    );
    const oldRow = this.host.customRow(pluginId, ownerId, ownerType);
    if (existingInstall && oldRow && existingInstall.version !== listing.current_version) {
      const oldManifest = parse(oldRow.manifest_json);
      const oldPerms = new Set((oldManifest.permissions ?? []).map((p: any) => p.key));
      const added = (manifest.permissions ?? []).filter((p: any) => !oldPerms.has(p.key));
      if (added.length && body?.confirm_new_permissions !== true) {
        return {
          ok: false as const, code: 'update_requires_confirmation',
          message: `新版本新增权限：${added.map((p: any) => p.key).join('、')}，请确认后更新`,
          added_permissions: added,
        };
      }
    }
    const ts = now();
    // 免费/会员授权记录（已购库派生）；买断/试用授权已在购买/试用时落
    if (pricing.mode === 'free') this.recordGrant(ownerType, ownerId, pluginId, 'free', { version_range: listing.current_version });
    else if (gate.grant_source === 'member') this.recordGrant(ownerType, ownerId, pluginId, 'member', { version_range: listing.current_version });
    else if (gate.grant_source === 'per_use') this.recordGrant(ownerType, ownerId, pluginId, 'per_use', { version_range: listing.current_version });

    if (!listing.is_builtin && !isAuthor) {
      const mark = `wm_${sha256(`${ownerType}:${ownerId}:${pluginId}:${versionRow.package_hash}`).slice(0, 24)}`;
      this.db.run(
        `INSERT INTO plugin_custom_manifests(owner_type,owner_user_id,plugin_id,manifest_json,author_id,author_name,
           source_kind,source_hash,review_status,distribution_mark,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
           manifest_json=excluded.manifest_json, author_id=excluded.author_id,
           author_name=excluded.author_name, source_kind='market',
           source_hash=excluded.source_hash, review_status='approved',
           distribution_mark=excluded.distribution_mark, updated_at=excluded.updated_at`,
        ownerType, ownerId, pluginId, JSON.stringify(manifest),
        listing.author_id, listing.author_name, 'market', versionRow.package_hash,
        'approved', mark, oldRow?.created_at ?? ts, ts,
      );
      this.host.recordDistributionMark?.(mark, pluginId, listing.author_owner_type, listing.author_owner_id, ownerType, ownerId, 'market', versionRow.package_hash);
    }
    this.db.run(
      `INSERT INTO plugin_market_installs(owner_type,owner_user_id,plugin_id,version,status,installed_at,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
         version=excluded.version, status='installed', updated_at=excluded.updated_at`,
      ownerType, ownerId, pluginId, listing.current_version, 'installed',
      existingInstall?.installed_at ?? ts, ts,
    );
    if (!this.host.row(pluginId, ownerId, ownerType) && !listing.is_builtin) {
      this.host.upsertUserState(ownerId, pluginId, { enabled: false, permissions: {} }, ownerType);
    }
    this.audit({
      plugin_id: pluginId, action: 'market_install', ok: true,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      author_owner_type: listing.author_owner_type, author_owner_id: listing.author_owner_id,
      detail: { version: listing.current_version, grant_source: gate.grant_source },
    });
    return {
      ok: true as const,
      message: '安装成功，请到插件中心详情授权并配置',
      listing: this.marketDetail(ownerType, ownerId, pluginId),
      plugin: await this.host.detail(pluginId, ownerId, ownerType),
    };
  }

  uninstallFromMarket(ownerType: string, ownerId: string, pluginId: string) {
    this.ensureTables();
    const ts = now();
    this.db.run(
      "UPDATE plugin_market_installs SET status='uninstalled', updated_at=? WHERE owner_type=? AND owner_user_id=? AND plugin_id=?",
      ts, ownerType, ownerId, pluginId,
    );
    this.db.run(
      'UPDATE plugin_user_state SET enabled=0, updated_at=? WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
      ts, ownerType, ownerId, pluginId,
    );
    this.audit({
      plugin_id: pluginId, action: 'market_uninstall', ok: true,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      detail: { keep_config: true, keep_grants: true },
    });
    return { ok: true as const, message: '已卸载（配置与已购授权保留，重新安装可恢复）' };
  }

  /** 已购库：免费授权/买断/会员/试用/按次 + 更新提示 */
  ownedLibrary(ownerType: string, ownerId: string) {
    this.ensureTables();
    this.seedBuiltinMarket();
    const grants = this.db.all(
      `SELECT g.*, l.name, l.status AS listing_status, l.current_version, l.pricing_json, l.manifest_json,
              l.author_name, l.category, l.type, l.is_builtin
       FROM plugin_grants g LEFT JOIN plugin_market_listings l ON l.plugin_id=g.plugin_id
       WHERE g.owner_type=? AND g.owner_user_id=? AND g.status='active'
       ORDER BY g.created_at DESC`,
      ownerType, ownerId,
    );
    const installs = new Map<string, any>(
      this.db.all(
        'SELECT * FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=?',
        ownerType, ownerId,
      ).map((i: any) => [i.plugin_id, i]),
    );
    // 买断优先：同插件多授权只展示最高优先一条，其余附在 grant_sources
    const priority: Record<string, number> = { buyout: 5, member: 4, trial: 3, per_use: 2, free: 1 };
    const byPlugin = new Map<string, any[]>();
    for (const g of grants) {
      if (!byPlugin.has(g.plugin_id)) byPlugin.set(g.plugin_id, []);
      byPlugin.get(g.plugin_id)!.push(g);
    }
    const items = [...byPlugin.entries()].map(([pluginId, rows]) => {
      const sorted = [...rows].sort((a, b) => (priority[b.grant_source] ?? 0) - (priority[a.grant_source] ?? 0));
      const top = sorted[0];
      const install = installs.get(pluginId);
      const manifest = top.manifest_json ? parse(top.manifest_json) : { id: pluginId };
      const gate = top.manifest_json ? this.memberGate(manifest, ownerType, ownerId) : null;
      return {
        plugin_id: pluginId,
        name: top.name ?? pluginId,
        category: top.category ?? 'other',
        type: top.type ?? 'tool',
        author_name: top.author_name ?? '',
        is_builtin: !!top.is_builtin,
        listing_status: top.listing_status ?? null,
        grant_source: top.grant_source,
        grant_sources: sorted.map((r) => r.grant_source),
        version_range: top.version_range,
        expires_at: top.expires_at,
        installed: !!install && install.status === 'installed',
        installed_version: install?.version ?? null,
        current_version: top.current_version ?? null,
        update_available: !!install && install.status === 'installed'
          && !!top.current_version && install.version !== top.current_version,
        // 前端契约别名（usePluginMarket/PluginOwnedPanel 形态）
        upgradable: !!install && install.status === 'installed'
          && !!top.current_version && install.version !== top.current_version,
        latest_version: top.current_version ?? null,
        version: install?.version ?? top.current_version ?? null,
        trial_expires_at: top.grant_source === 'trial' ? top.expires_at : null,
        member_expires_at: top.grant_source === 'member' ? top.expires_at : null,
        per_use_points: top.pricing_json ? normalizePricing(parse(top.pricing_json)).per_use_points ?? null : null,
        // 会员到期停用保留配置：gate 不 allowed 且有 member 授权即到期态
        member_expired: sorted.some((r) => r.grant_source === 'member')
          && !sorted.some((r) => r.grant_source === 'buyout')
          && gate != null && !gate.allowed,
        price_types: top.pricing_json ? derivePriceTypes(normalizePricing(parse(top.pricing_json))) : ['free'],
        pricing: top.pricing_json ? normalizePricing(parse(top.pricing_json)) : null,
        created_at: top.created_at,
      };
    });
    return { items, market_config: this.marketConfig() };
  }

  rate(ownerType: string, ownerId: string, pluginId: string, rating: any, comment = '') {
    this.ensureTables();
    const value = Math.floor(Number(rating));
    if (!(value >= 1 && value <= 5)) return { ok: false as const, message: '评分必须为 1-5 整数' };
    const install = this.db.get(
      "SELECT * FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND status IN ('installed','revoked')",
      ownerType, ownerId, pluginId,
    );
    const stateRow = this.host.row(pluginId, ownerId, ownerType);
    if (!install && !stateRow) {
      return { ok: false as const, code: 'not_installed', message: '评价只对已安装用户开放' };
    }
    const ts = now();
    this.db.run(
      `INSERT INTO plugin_market_ratings(owner_type,owner_user_id,plugin_id,rating,comment,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
         rating=excluded.rating, comment=excluded.comment, updated_at=excluded.updated_at`,
      ownerType, ownerId, pluginId, value, String(comment ?? '').slice(0, 500), ts, ts,
    );
    return { ok: true as const, message: '评价已保存', stats: this.listingStats(pluginId) };
  }

  // ───────────────────────── 举报与侵权投诉 ─────────────────────────

  report(ownerType: string, ownerId: string, pluginId: string, body: any = {}) {
    this.ensureTables();
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (!listing) return { ok: false as const, message: '插件不存在' };
    const kind = body?.kind === 'infringement' ? 'infringement' : 'report';
    const reason = String(body?.reason ?? '').trim();
    if (!reason) return { ok: false as const, message: '请填写举报/投诉原因' };
    const id = randomUUID();
    const ts = now();
    // 侵权投诉形式成立（有权利证明/定位）即通知作者并临时下架、收益冻结（§12.2）
    const tempDelist = kind === 'infringement' && String(body?.evidence ?? '').trim().length > 0;
    this.db.run(
      `INSERT INTO plugin_market_reports(id,plugin_id,reporter_owner_type,reporter_owner_id,kind,reason,evidence,
         status,revenue_frozen,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      id, pluginId, ownerType, ownerId, kind, reason.slice(0, 1000),
      String(body?.evidence ?? '').slice(0, 2000),
      tempDelist ? 'temp_delisted' : 'open', tempDelist ? 1 : 0, ts, ts,
    );
    if (tempDelist && listing.status === 'approved') {
      this.db.run(
        "UPDATE plugin_market_listings SET status='suspended', revenue_frozen=1, updated_at=? WHERE plugin_id=?",
        ts, pluginId,
      );
    }
    this.audit({
      plugin_id: pluginId, action: kind === 'infringement' ? 'infringement_report' : 'market_report', ok: true,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      author_owner_type: listing.author_owner_type, author_owner_id: listing.author_owner_id,
      detail: { report_id: id, kind, temp_delisted: tempDelist },
    });
    return {
      ok: true as const, report_id: id,
      status: tempDelist ? 'temp_delisted' : 'open',
      message: tempDelist
        ? '侵权投诉已受理：已通知作者并临时下架，收益冻结，等待作者申诉'
        : '举报已受理，平台将核查处理',
    };
  }

  appealReport(ownerType: string, ownerId: string, reportId: string, body: any = {}) {
    this.ensureTables();
    const report = this.db.get('SELECT * FROM plugin_market_reports WHERE id=?', reportId);
    if (!report) return { ok: false as const, message: '投诉记录不存在' };
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', report.plugin_id);
    if (!listing || listing.author_owner_type !== ownerType || listing.author_owner_id !== ownerId) {
      return { ok: false as const, message: '只有插件作者可以申诉' };
    }
    const response = String(body?.response ?? body?.evidence ?? '').trim();
    if (!response) return { ok: false as const, message: '请填写申诉说明或授权证明' };
    this.db.run(
      "UPDATE plugin_market_reports SET status='appeal_pending', author_response=?, updated_at=? WHERE id=?",
      response.slice(0, 2000), now(), reportId,
    );
    this.audit({
      plugin_id: report.plugin_id, action: 'infringement_appeal', ok: true,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      detail: { report_id: reportId },
    });
    return { ok: true as const, message: '申诉已提交，收益继续冻结至平台结论', status: 'appeal_pending' };
  }

  listReports(status = '') {
    this.ensureTables();
    const rows = status
      ? this.db.all('SELECT * FROM plugin_market_reports WHERE status=? ORDER BY created_at DESC LIMIT 100', status)
      : this.db.all('SELECT * FROM plugin_market_reports ORDER BY created_at DESC LIMIT 100');
    return rows.map((r: any) => ({
      report_id: r.id, plugin_id: r.plugin_id, kind: r.kind, reason: r.reason,
      evidence: r.evidence, status: r.status, author_response: r.author_response,
      decision: r.decision, revenue_frozen: !!r.revenue_frozen,
      created_at: r.created_at, updated_at: r.updated_at, resolved_at: r.resolved_at,
    }));
  }

  /** 平台结论：restore 恢复上架解冻 / ban 查实下架封禁梯度+已购退款 / reject 投诉不成立 */
  decideReport(adminId: string, reportId: string, decision: string, note = '') {
    this.ensureTables();
    const report = this.db.get('SELECT * FROM plugin_market_reports WHERE id=?', reportId);
    if (!report) return { ok: false as const, message: '投诉记录不存在' };
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', report.plugin_id);
    const ts = now();
    let refunded = 0;
    let sanction = '';
    if (decision === 'restore' || decision === 'reject') {
      const status = decision === 'restore' ? 'resolved_restored' : 'rejected';
      this.db.run(
        'UPDATE plugin_market_reports SET status=?, decision=?, revenue_frozen=0, resolved_at=?, updated_at=? WHERE id=?',
        status, note || decision, ts, ts, reportId,
      );
      if (listing && listing.status === 'suspended') {
        this.db.run(
          "UPDATE plugin_market_listings SET status='approved', revenue_frozen=0, updated_at=? WHERE plugin_id=?",
          ts, report.plugin_id,
        );
      }
    } else if (decision === 'ban' || decision === 'delist') {
      this.db.run(
        "UPDATE plugin_market_reports SET status='resolved_banned', decision=?, resolved_at=?, updated_at=? WHERE id=?",
        note || decision, ts, ts, reportId,
      );
      this.db.run(
        "UPDATE plugin_market_listings SET status='delisted', revenue_frozen=1, updated_at=? WHERE plugin_id=?",
        ts, report.plugin_id,
      );
      // 重复侵权梯度：首次警告、二次暂停 90 天、三次永久封禁市场作者权限
      if (listing?.author_owner_id) {
        const account = this.ensureAuthorAccount(listing.author_owner_type, listing.author_owner_id);
        const level = Number(account.violation_level ?? 0) + 1;
        const suspendedUntil = level >= 3
          ? '9999-12-31T00:00:00.000Z'
          : level === 2
            ? new Date(Date.now() + 90 * 86400_000).toISOString()
            : null;
        sanction = level >= 3 ? '永久封禁市场作者权限' : level === 2 ? '暂停上架资格 90 天' : '警告并下架';
        this.db.run(
          'UPDATE plugin_author_accounts SET violation_level=?, market_suspended_until=?, updated_at=? WHERE author_owner_type=? AND author_owner_id=?',
          level, suspendedUntil, ts, listing.author_owner_type, listing.author_owner_id,
        );
      }
      refunded = this.autoRefundDelisted(report.plugin_id, note || '侵权/违规下架退款');
    } else if (decision === 'freeze') {
      this.db.run(
        'UPDATE plugin_market_reports SET decision=?, revenue_frozen=1, updated_at=? WHERE id=?',
        note || 'freeze_earnings', ts, reportId,
      );
      this.db.run('UPDATE plugin_market_listings SET revenue_frozen=1, updated_at=? WHERE plugin_id=?', ts, report.plugin_id);
      sanction = '收益已冻结（上架状态不变）';
    } else {
      return { ok: false as const, message: 'decision 只允许 restore/reject/ban/freeze' };
    }
    this.audit({
      plugin_id: report.plugin_id, action: 'report_decision', ok: decision !== 'ban',
      actor_owner_type: 'admin', actor_owner_id: adminId,
      author_owner_type: listing?.author_owner_type ?? '', author_owner_id: listing?.author_owner_id ?? '',
      detail: { report_id: reportId, decision, sanction, auto_refunded_orders: refunded },
    });
    return {
      ok: true as const, decision, sanction,
      auto_refunded_orders: refunded,
      message: decision === 'ban' ? `已查实下架（${sanction}），已购订单自动退款 ${refunded} 笔` : '处理完成',
    };
  }

  // ───────────────────────── P2b 付费生态（开关默认关） ─────────────────────────

  ensureAuthorAccount(ownerType: string, ownerId: string) {
    this.db.run(
      `INSERT OR IGNORE INTO plugin_author_accounts(author_owner_type,author_owner_id,updated_at) VALUES(?,?,?)`,
      ownerType, ownerId, now(),
    );
    return this.db.get(
      'SELECT * FROM plugin_author_accounts WHERE author_owner_type=? AND author_owner_id=?',
      ownerType, ownerId,
    );
  }

  private authorLedger(
    authorType: string, authorId: string, pluginId: string, orderId: string,
    kind: string, deltaPending: number, idempotencyKey: string, detail: any = {},
  ) {
    if (!authorId || deltaPending === 0) return;
    const account = this.ensureAuthorAccount(authorType, authorId);
    const pendingAfter = Number(account.pending_points ?? 0) + deltaPending;
    const inserted = this.db.run(
      `INSERT OR IGNORE INTO plugin_author_ledger(id,author_owner_type,author_owner_id,plugin_id,order_id,kind,
         delta_pending,pending_after,month,idempotency_key,detail_json,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), authorType, authorId, pluginId, orderId, kind,
      deltaPending, pendingAfter, monthOf(), idempotencyKey, JSON.stringify(detail), now(),
    );
    if (Number(inserted?.changes ?? 0) > 0) {
      this.db.run(
        'UPDATE plugin_author_accounts SET pending_points=?, updated_at=? WHERE author_owner_type=? AND author_owner_id=?',
        pendingAfter, now(), authorType, authorId,
      );
    }
  }

  private balanceOf(ownerId: string): number {
    try {
      const row = this.db.get('SELECT credits FROM balances WHERE user_id=?', ownerId);
      return Number(row?.credits ?? 0);
    } catch { return 0; }
  }

  /** 积分账本变动（balances + ledger 同事务由调用方 tx 包裹） */
  private moveCredits(ownerId: string, delta: number, kind: string, reference: string, label: string, snapshot: any = {}) {
    if (!this.db.get('SELECT user_id FROM balances WHERE user_id=?', ownerId)) {
      this.db.run('INSERT INTO balances(user_id,credits) VALUES(?,0)', ownerId);
    }
    const next = this.balanceOf(ownerId) + delta;
    if (next < 0) throw new Error('积分余额不足');
    this.db.run(
      'UPDATE balances SET credits=?, total_spent=COALESCE(total_spent,0)+? WHERE user_id=?',
      next, delta < 0 ? -delta : 0, ownerId,
    );
    this.db.run(
      `INSERT INTO ledger(id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at,snapshot_json)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), ownerId, '', kind, reference, label, delta, next, now(), JSON.stringify(snapshot),
    );
    return next;
  }

  private tx<T>(fn: () => T): T {
    if (typeof this.db.tx === 'function') return this.db.tx(fn);
    return fn();
  }

  /** 购物车逐行后端重算（不信前端价格，只核对标记不一致） */
  quote(ownerType: string, ownerId: string, items: any[] = []) {
    this.ensureTables();
    this.seedBuiltinMarket();
    const cfg = this.marketConfig();
    const lines = (Array.isArray(items) ? items : []).slice(0, 20).map((item) => {
      const pluginId = String(item?.plugin_id ?? item?.id ?? '');
      const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
      if (!listing || listing.status !== 'approved') {
        return { plugin_id: pluginId, ok: false, message: '插件未上架或已下架', price_points: 0 };
      }
      const manifest = parse(listing.manifest_json);
      const pricing = normalizePricing(manifest.pricing);
      const gate = this.memberGate(manifest, ownerType, ownerId);
      const tier = this.host.currentMemberTier(ownerId, ownerType);
      const memberTierOk = pricing.member_tier !== 'none'
        && memberTierRank(tier) >= memberTierRank(pricing.member_tier ?? 'none');
      const wantBuyout = item?.mode === 'buyout';
      let price = 0;
      let grantSource = gate.grant_source;
      let ok = true;
      let message = '';
      if (pricing.mode === 'free') {
        grantSource = 'free';
      } else if (this.hasGrant(ownerType, ownerId, pluginId, 'buyout')) {
        grantSource = 'buyout';
        message = '已买断 · 长期有效，无需重复购买';
      } else if (pricing.member_access === 'included' && memberTierOk && !wantBuyout) {
        grantSource = 'member';
        message = '会员权益免费安装';
      } else if (pricing.mode === 'per_use') {
        grantSource = 'per_use';
        price = 0;
        message = cfg.paid_ready
          ? `按次使用 ${pricing.per_use_points} 积分/次，安装不收费、调用扣分`
          : cfg.paid_block_reason;
        ok = cfg.paid_ready || gate.allowed;
      } else {
        // buyout（含会员折扣价）
        grantSource = 'buyout';
        price = pricing.member_access === 'discount' && memberTierOk && pricing.member_points_price != null
          ? pricing.member_points_price
          : (pricing.points_price ?? 0);
        if (!cfg.paid_ready) {
          ok = false;
          message = cfg.paid_block_reason;
        }
      }
      const isSelf = listing.author_owner_type === ownerType && listing.author_owner_id === ownerId;
      const commissionRate = listing.is_builtin || isSelf ? 0 : cfg.commission_rate_percent / 100;
      const commission = Math.floor(price * commissionRate);
      const clientPrice = item?.price_points != null ? Number(item.price_points) : null;
      return {
        plugin_id: pluginId,
        name: listing.name,
        ok,
        message,
        mode: pricing.mode,
        grant_source: grantSource,
        price_points: price,
        per_use_points: pricing.per_use_points ?? null,
        commission_rate_percent: commissionRate * 100,
        commission_points: commission,
        author_points: isSelf ? 0 : price - commission,
        self_purchase: isSelf,
        is_builtin: !!listing.is_builtin,
        version_range: listing.current_version,
        price_types: derivePriceTypes(pricing),
        pricing,
        client_price_mismatch: clientPrice != null && clientPrice !== price,
      };
    });
    return {
      lines,
      total_points: lines.reduce((s, l: any) => s + (l.ok ? l.price_points : 0), 0),
      balance_points: ownerType === 'user' ? this.balanceOf(ownerId) : null,
      market_config: cfg,
    };
  }

  /**
   * 购买即授权：逐行订单 + 价格快照 + 幂等；开关关明示不可买不假装，
   * 已购授权不受开关影响。同 owner 自买不产生作者收益。
   */
  checkout(ownerType: string, ownerId: string, body: any = {}) {
    this.ensureTables();
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length) return { ok: false as const, code: 'empty_cart', message: '购物车为空' };
    const idempotencyKey = String(body?.idempotency_key ?? '').trim();
    if (idempotencyKey) {
      const existing = this.db.all(
        'SELECT * FROM plugin_orders WHERE buyer_owner_type=? AND buyer_owner_id=? AND idempotency_key LIKE ?',
        ownerType, ownerId, `${idempotencyKey}:%`,
      );
      if (existing.length) {
        return {
          ok: true as const, idempotent_replay: true,
          message: '重复提交已拦截，返回原订单（防重放）',
          orders: existing.map((o: any) => this.orderView(o)),
          balance_points: ownerType === 'user' ? this.balanceOf(ownerId) : null,
        };
      }
    }
    // 防刷单限流：单账号每小时购买行数上限
    const recent = this.db.get(
      `SELECT COUNT(*) AS n FROM plugin_orders
       WHERE buyer_owner_type=? AND buyer_owner_id=? AND created_at>?`,
      ownerType, ownerId, new Date(Date.now() - 3600_000).toISOString(),
    );
    if (Number(recent?.n ?? 0) + items.length > 30) {
      this.violation('*', ownerType, ownerId, 'checkout_rate_limit', { recent: Number(recent?.n ?? 0) });
      return { ok: false as const, code: 'rate_limited', message: '购买过于频繁，已限流，请稍后再试' };
    }
    const quoted = this.quote(ownerType, ownerId, items);
    const blocked = quoted.lines.filter((l: any) => !l.ok);
    if (blocked.length) {
      return {
        ok: false as const, code: 'not_purchasable',
        message: blocked.map((l: any) => `${l.plugin_id}：${l.message}`).join('；'),
        quote: quoted,
      };
    }
    if (ownerType !== 'user' && quoted.total_points > 0) {
      return { ok: false as const, code: 'admin_no_credits', message: '管理员独立中心不走积分购买（免费/会员权益可用）', quote: quoted };
    }
    if (quoted.total_points > 0 && this.balanceOf(ownerId) < quoted.total_points) {
      return {
        ok: false as const, code: 'insufficient_credits',
        message: `积分不足：需 ${quoted.total_points}，余额 ${this.balanceOf(ownerId)}`,
        quote: quoted,
      };
    }
    const checkoutId = randomUUID();
    const orders: any[] = [];
    this.tx(() => {
      quoted.lines.forEach((line: any, index: number) => {
        const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', line.plugin_id);
        // 异常共享/刷单信号：同作者短时多单标记（不拦截，风控留痕）
        const sameAuthorRecent = listing?.author_owner_id
          ? Number(this.db.get(
              `SELECT COUNT(*) AS n FROM plugin_orders WHERE buyer_owner_id=? AND author_owner_id=?
               AND created_at>? AND status='paid'`,
              ownerId, listing.author_owner_id, new Date(Date.now() - 86400_000).toISOString(),
            )?.n ?? 0)
          : 0;
        const riskFlags: string[] = [];
        if (line.self_purchase) riskFlags.push('self_purchase');
        if (sameAuthorRecent >= 5) riskFlags.push('same_author_burst');
        const orderId = randomUUID();
        const snapshot = {
          plugin_id: line.plugin_id, name: line.name, mode: line.mode,
          price_points: line.price_points, commission_rate_percent: line.commission_rate_percent,
          commission_points: line.commission_points, author_points: line.author_points,
          version_range: line.version_range, pricing: line.pricing,
          grant_source: line.grant_source, self_purchase: line.self_purchase,
        };
        this.db.run(
          `INSERT INTO plugin_orders(id,checkout_id,buyer_owner_type,buyer_owner_id,plugin_id,version_range,mode,
             price_points,commission_rate,commission_points,author_points,author_owner_type,author_owner_id,
             status,self_purchase,risk_flags_json,snapshot_json,idempotency_key,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          orderId, checkoutId, ownerType, ownerId, line.plugin_id, line.version_range, line.mode,
          line.price_points, line.commission_rate_percent / 100, line.commission_points,
          line.author_points, listing?.author_owner_type ?? '', listing?.author_owner_id ?? '',
          'paid', line.self_purchase ? 1 : 0, JSON.stringify(riskFlags),
          JSON.stringify(snapshot),
          idempotencyKey ? `${idempotencyKey}:${index}:${line.plugin_id}` : '',
          now(),
        );
        if (line.price_points > 0) {
          this.moveCredits(ownerId, -line.price_points, 'plugin_purchase', orderId,
            `购买插件「${line.name}」`, snapshot);
        }
        if (!line.self_purchase && !line.is_builtin && line.author_points > 0) {
          this.authorLedger(
            listing.author_owner_type, listing.author_owner_id, line.plugin_id, orderId,
            'sale', line.author_points, `sale:${orderId}`, snapshot,
          );
        }
        this.recordGrant(ownerType, ownerId, line.plugin_id, line.grant_source, {
          version_range: line.version_range, order_id: orderId,
        });
        orders.push(this.orderView(this.db.get('SELECT * FROM plugin_orders WHERE id=?', orderId)));
        this.audit({
          plugin_id: line.plugin_id, action: 'market_purchase', ok: true,
          actor_owner_type: ownerType, actor_owner_id: ownerId,
          author_owner_type: listing?.author_owner_type ?? '', author_owner_id: listing?.author_owner_id ?? '',
          detail: { order_id: orderId, price_points: line.price_points, grant_source: line.grant_source, risk_flags: riskFlags },
        });
      });
    });
    return {
      ok: true as const,
      message: '购买成功，授权已生效（长期有效）',
      checkout_id: checkoutId,
      orders,
      total_points: quoted.total_points,
      balance_points: ownerType === 'user' ? this.balanceOf(ownerId) : null,
    };
  }

  orderView(o: any) {
    return {
      order_id: o.id, checkout_id: o.checkout_id, plugin_id: o.plugin_id,
      mode: o.mode, price_points: o.price_points,
      commission_rate_percent: Math.round(Number(o.commission_rate ?? 0) * 1000) / 10,
      commission_points: o.commission_points, author_points: o.author_points,
      status: o.status, self_purchase: !!o.self_purchase,
      risk_flags: parse(o.risk_flags_json, []),
      snapshot: parse(o.snapshot_json),
      version_range: o.version_range,
      created_at: o.created_at, refunded_at: o.refunded_at, refund_reason: o.refund_reason,
    };
  }

  myOrders(ownerType: string, ownerId: string) {
    this.ensureTables();
    return this.db.all(
      'SELECT * FROM plugin_orders WHERE buyer_owner_type=? AND buyer_owner_id=? ORDER BY created_at DESC LIMIT 100',
      ownerType, ownerId,
    ).map((o: any) => this.orderView(o));
  }

  /**
   * 退款（§11.5）：窗口内未就绪/未实际使用可退；已用不退；
   * 违规下架/版本吊销可退。冲正幂等：重复请求返回原结果不重复退。
   */
  refund(ownerType: string, ownerId: string, orderId: string, reason = '', opts: any = {}) {
    this.ensureTables();
    const order = this.db.get('SELECT * FROM plugin_orders WHERE id=?', orderId);
    if (!order) return { ok: false as const, message: '订单不存在' };
    if (!opts.admin && !(order.buyer_owner_type === ownerType && order.buyer_owner_id === ownerId)) {
      return { ok: false as const, message: '只能退自己的订单' };
    }
    if (order.status === 'refunded') {
      return { ok: true as const, idempotent_replay: true, message: '订单已退款（幂等，不重复退）', order: this.orderView(order) };
    }
    if (order.status !== 'paid') return { ok: false as const, message: `订单状态 ${order.status} 不能退款` };
    const cfg = this.marketConfig();
    const ageMs = Date.now() - new Date(order.created_at).getTime();
    const withinWindow = ageMs <= cfg.refund_window_days * 86400_000;
    const used = Number(this.db.get(
      `SELECT COUNT(*) AS n FROM plugin_usage_events
       WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND success=1 AND created_at>=?`,
      order.buyer_owner_type, order.buyer_owner_id, order.plugin_id, order.created_at,
    )?.n ?? 0) > 0;
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', order.plugin_id);
    const violationDelisted = listing?.status === 'delisted';
    if (!opts.force && !violationDelisted) {
      if (!withinWindow) {
        return { ok: false as const, code: 'refund_window_expired', message: `已超过 ${cfg.refund_window_days} 天退款窗口` };
      }
      if (used) {
        return { ok: false as const, code: 'already_used', message: '插件已实际使用，按规则不退（描述严重不符可举报申诉）' };
      }
    }
    this.tx(() => {
      const fresh = this.db.get('SELECT * FROM plugin_orders WHERE id=?', orderId);
      if (fresh.status === 'refunded') return;
      this.db.run(
        "UPDATE plugin_orders SET status='refunded', refunded_at=?, refund_reason=? WHERE id=?",
        now(), reason || '用户申请退款', orderId,
      );
      if (fresh.price_points > 0 && fresh.buyer_owner_type === 'user') {
        this.moveCredits(fresh.buyer_owner_id, fresh.price_points, 'plugin_refund', orderId,
          `插件退款「${fresh.plugin_id}」`, parse(fresh.snapshot_json));
      }
      // 作者收益冲正（含抽成同步冲正：作者只冲 author_points，平台抽成不入账）
      if (!fresh.self_purchase && fresh.author_points > 0 && fresh.author_owner_id) {
        this.authorLedger(
          fresh.author_owner_type, fresh.author_owner_id, fresh.plugin_id, orderId,
          'refund_reversal', -fresh.author_points, `refund:${orderId}`,
          { reason: reason || '退款冲正' },
        );
      }
      // 收回该订单授权（无其他有效买断订单时）
      const snapshot = parse(fresh.snapshot_json);
      const grantSource = snapshot.grant_source ?? 'buyout';
      const otherPaid = this.db.get(
        `SELECT COUNT(*) AS n FROM plugin_orders WHERE buyer_owner_type=? AND buyer_owner_id=?
         AND plugin_id=? AND status='paid' AND id<>?`,
        fresh.buyer_owner_type, fresh.buyer_owner_id, fresh.plugin_id, orderId,
      );
      if (Number(otherPaid?.n ?? 0) === 0) {
        this.db.run(
          `UPDATE plugin_grants SET status='revoked', updated_at=?
           WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND grant_source=?`,
          now(), fresh.buyer_owner_type, fresh.buyer_owner_id, fresh.plugin_id, grantSource,
        );
        this.db.run(
          'UPDATE plugin_user_state SET enabled=0, updated_at=? WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
          now(), fresh.buyer_owner_type, fresh.buyer_owner_id, fresh.plugin_id,
        );
      }
    });
    this.audit({
      plugin_id: order.plugin_id, action: 'market_refund', ok: true,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      author_owner_type: order.author_owner_type, author_owner_id: order.author_owner_id,
      detail: { order_id: orderId, price_points: order.price_points, reason },
    });
    return {
      ok: true as const, message: '退款成功，积分原路退回、授权已收回',
      order: this.orderView(this.db.get('SELECT * FROM plugin_orders WHERE id=?', orderId)),
      balance_points: order.buyer_owner_type === 'user' ? this.balanceOf(order.buyer_owner_id) : null,
    };
  }

  /** 违规下架自动退款全部已付订单（幂等） */
  autoRefundDelisted(pluginId: string, reason: string): number {
    const orders = this.db.all(
      "SELECT * FROM plugin_orders WHERE plugin_id=? AND status='paid' AND price_points>0",
      pluginId,
    );
    let count = 0;
    for (const o of orders) {
      const r = this.refund(o.buyer_owner_type, o.buyer_owner_id, o.id, reason, { force: true });
      if (r.ok) count++;
    }
    return count;
  }

  /** 试用：每账号每插件一次，试用到期停用保留配置 */
  startTrial(ownerType: string, ownerId: string, pluginId: string) {
    this.ensureTables();
    this.seedBuiltinMarket();
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (!listing || listing.status !== 'approved') return { ok: false as const, message: '插件未上架' };
    const manifest = parse(listing.manifest_json);
    const pricing = normalizePricing(manifest.pricing);
    if (!pricing.trial_days) return { ok: false as const, message: '该插件未提供试用' };
    const existing = this.db.get(
      `SELECT * FROM plugin_grants WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND grant_source='trial'`,
      ownerType, ownerId, pluginId,
    );
    if (existing) return { ok: false as const, code: 'trial_used', message: '同一账号同一插件只试一次，你已试用过' };
    const expires = new Date(Date.now() + pricing.trial_days * 86400_000).toISOString();
    this.recordGrant(ownerType, ownerId, pluginId, 'trial', {
      version_range: listing.current_version, expires_at: expires,
    });
    this.audit({
      plugin_id: pluginId, action: 'market_trial', ok: true,
      actor_owner_type: ownerType, actor_owner_id: ownerId,
      detail: { trial_days: pricing.trial_days, expires_at: expires },
    });
    return { ok: true as const, message: `试用已开通 ${pricing.trial_days} 天，到期停用保留配置`, expires_at: expires };
  }

  authorAccountView(ownerType: string, ownerId: string) {
    this.ensureTables();
    const account = this.ensureAuthorAccount(ownerType, ownerId);
    const ledger = this.db.all(
      `SELECT * FROM plugin_author_ledger WHERE author_owner_type=? AND author_owner_id=?
       ORDER BY created_at DESC LIMIT 100`,
      ownerType, ownerId,
    ).map((r: any) => ({
      id: r.id, plugin_id: r.plugin_id, order_id: r.order_id, kind: r.kind,
      delta_pending: r.delta_pending, pending_after: r.pending_after,
      month: r.month, detail: parse(r.detail_json), created_at: r.created_at,
    }));
    const settlements = this.db.all(
      'SELECT * FROM plugin_settlements WHERE author_owner_type=? AND author_owner_id=? ORDER BY month DESC',
      ownerType, ownerId,
    );
    return {
      pending_points: Number(account.pending_points ?? 0),
      settled_points_total: Number(account.settled_points_total ?? 0),
      frozen_points: Number(account.frozen_points ?? 0),
      violation_level: Number(account.violation_level ?? 0),
      market_suspended_until: account.market_suspended_until,
      settlement_threshold_points: this.marketConfig().settlement_threshold_points,
      ledger, settlements,
      note: '作者收益先以积分入账，可在系统内消费；积分转现金涉及合规，后排明示未开通',
    };
  }

  /**
   * 月结：作者待结算满阈值（默认 1000）自动入账积分余额。
   * 收益冻结（侵权临时下架）期间整户暂缓结算并明示。
   */
  settleAuthors(adminId: string, month = monthOf()) {
    this.ensureTables();
    const cfg = this.marketConfig();
    const accounts = this.db.all(
      'SELECT * FROM plugin_author_accounts WHERE pending_points>=?',
      cfg.settlement_threshold_points,
    );
    const results: any[] = [];
    for (const account of accounts) {
      const frozen = this.db.get(
        `SELECT COUNT(*) AS n FROM plugin_market_listings
         WHERE author_owner_type=? AND author_owner_id=? AND revenue_frozen=1`,
        account.author_owner_type, account.author_owner_id,
      );
      if (Number(frozen?.n ?? 0) > 0) {
        results.push({
          author_owner_id: account.author_owner_id, status: 'frozen',
          message: '有插件收益冻结中，暂缓结算',
        });
        continue;
      }
      const existing = this.db.get(
        'SELECT * FROM plugin_settlements WHERE author_owner_type=? AND author_owner_id=? AND month=?',
        account.author_owner_type, account.author_owner_id, month,
      );
      if (existing) {
        results.push({ author_owner_id: account.author_owner_id, status: 'already_settled', month });
        continue;
      }
      const amount = Number(account.pending_points);
      this.tx(() => {
        this.db.run(
          `INSERT INTO plugin_settlements(id,author_owner_type,author_owner_id,month,amount_points,status,created_at)
           VALUES(?,?,?,?,?,'settled',?)`,
          randomUUID(), account.author_owner_type, account.author_owner_id, month, amount, now(),
        );
        this.authorLedger(
          account.author_owner_type, account.author_owner_id, '', '',
          'settlement', -amount, `settlement:${account.author_owner_type}:${account.author_owner_id}:${month}`,
          { month },
        );
        this.db.run(
          'UPDATE plugin_author_accounts SET settled_points_total=settled_points_total+?, updated_at=? WHERE author_owner_type=? AND author_owner_id=?',
          amount, now(), account.author_owner_type, account.author_owner_id,
        );
        if (account.author_owner_type === 'user') {
          this.moveCredits(account.author_owner_id, amount, 'plugin_author_settlement',
            `settlement:${month}`, `插件作者收益月结 ${month}`, { month });
        }
      });
      results.push({ author_owner_id: account.author_owner_id, status: 'settled', amount_points: amount, month });
    }
    this.audit({
      plugin_id: '*', action: 'author_settlement', ok: true,
      actor_owner_type: 'admin', actor_owner_id: adminId,
      detail: { month, results: results.length },
    });
    return { ok: true as const, month, threshold_points: cfg.settlement_threshold_points, results };
  }

  /**
   * 会员池分成：按有效使用分配（去重活跃用户为主、成功调用为辅，
   * 单用户单插件封顶；同 owner/作者自用不计）。池子积分后台配置，
   * 明细对作者透明（author ledger detail）。
   */
  runMemberPool(adminId: string, month = monthOf(), poolPointsInput?: number) {
    this.ensureTables();
    const cfg = this.marketConfig();
    const pool = poolPointsInput != null
      ? Math.max(0, Math.floor(Number(poolPointsInput)) || 0)
      : cfg.member_pool_points_monthly;
    if (pool <= 0) {
      return { ok: false as const, code: 'pool_empty', message: '会员池本月积分为 0（后台 plugin_member_pool_points_monthly 未配置），不分配' };
    }
    const existing = this.db.get('SELECT * FROM plugin_member_pool_runs WHERE month=?', month);
    if (existing) {
      return { ok: true as const, idempotent_replay: true, message: '该月会员池已分配（幂等）', month, detail: parse(existing.detail_json) };
    }
    const events = this.db.all(
      `SELECT e.plugin_id, e.owner_type, e.owner_user_id, e.author_owner_type, e.author_owner_id,
              COUNT(*) AS calls
       FROM plugin_usage_events e
       JOIN plugin_market_listings l ON l.plugin_id=e.plugin_id
       WHERE e.success=1 AND e.grant_source='member' AND substr(e.created_at,1,7)=?
         AND l.is_builtin=0 AND l.status<>'delisted' AND l.revenue_frozen=0
       GROUP BY e.plugin_id, e.owner_type, e.owner_user_id`,
      month,
    ).filter((e: any) => !(e.owner_type === e.author_owner_type && e.owner_user_id === e.author_owner_id));
    // score = Σ_user (10 + min(calls,20))：活跃用户权重高、刷调用封顶
    const byPlugin = new Map<string, { score: number; active_users: number; calls: number; author_type: string; author_id: string }>();
    for (const e of events) {
      const cur = byPlugin.get(e.plugin_id) ?? {
        score: 0, active_users: 0, calls: 0,
        author_type: e.author_owner_type, author_id: e.author_owner_id,
      };
      cur.score += 10 + Math.min(Number(e.calls), 20);
      cur.active_users += 1;
      cur.calls += Number(e.calls);
      byPlugin.set(e.plugin_id, cur);
    }
    const totalScore = [...byPlugin.values()].reduce((s, v) => s + v.score, 0);
    if (!totalScore) {
      return { ok: false as const, code: 'no_usage', message: '该月无会员有效使用记录，不分配' };
    }
    const allocations: any[] = [];
    let distributed = 0;
    const entries = [...byPlugin.entries()].sort((a, b) => b[1].score - a[1].score);
    entries.forEach(([pluginId, v], index) => {
      const amount = index === entries.length - 1
        ? pool - distributed
        : Math.floor((pool * v.score) / totalScore);
      distributed += amount;
      allocations.push({
        plugin_id: pluginId, author_owner_type: v.author_type, author_owner_id: v.author_id,
        active_users: v.active_users, successful_calls: v.calls, score: v.score,
        share_percent: Math.round((v.score / totalScore) * 1000) / 10,
        amount_points: amount,
      });
    });
    this.tx(() => {
      this.db.run(
        'INSERT INTO plugin_member_pool_runs(id,month,pool_points,detail_json,created_at) VALUES(?,?,?,?,?)',
        randomUUID(), month, pool, JSON.stringify({ allocations }), now(),
      );
      for (const a of allocations) {
        if (a.amount_points > 0 && a.author_owner_id) {
          this.authorLedger(
            a.author_owner_type, a.author_owner_id, a.plugin_id, '',
            'member_pool', a.amount_points, `member_pool:${month}:${a.plugin_id}`,
            { month, pool_points: pool, ...a },
          );
        }
      }
    });
    this.audit({
      plugin_id: '*', action: 'member_pool_run', ok: true,
      actor_owner_type: 'admin', actor_owner_id: adminId,
      detail: { month, pool_points: pool, plugins: allocations.length },
    });
    return { ok: true as const, month, pool_points: pool, allocations };
  }

  // ───────────────────────── 调用：沙箱 / 按次 / 使用记录 ─────────────────────────

  recordUsage(ownerType: string, ownerId: string, pluginId: string, grantSource: string, success: boolean, authorType = '', authorId = '') {
    try {
      this.db.run(
        `INSERT INTO plugin_usage_events(id,owner_type,owner_user_id,plugin_id,author_owner_type,author_owner_id,grant_source,success,created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        randomUUID(), ownerType, ownerId, pluginId, authorType, authorId, grantSource, success ? 1 : 0, now(),
      );
    } catch { /* 使用记录失败不拖垮调用 */ }
  }

  /** 异常共享检测：短时调用量突增先限流提醒并记违规（§12.3） */
  abnormalSharingCheck(ownerType: string, ownerId: string, pluginId: string): { ok: boolean; message: string } {
    const limit = Math.max(10, Math.floor(configNumber('plugin_market_abnormal_calls_per_hour', 120)));
    const row = this.db.get(
      `SELECT COUNT(*) AS n FROM plugin_usage_events
       WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND created_at>?`,
      ownerType, ownerId, pluginId, new Date(Date.now() - 3600_000).toISOString(),
    );
    if (Number(row?.n ?? 0) >= limit) {
      this.violation(pluginId, ownerType, ownerId, 'abnormal_sharing_rate', { calls_last_hour: Number(row.n), limit });
      return { ok: false, message: '调用量异常突增，已限流提醒；如为本人正常使用请稍后再试，共享授权会被收回' };
    }
    return { ok: true, message: '' };
  }

  /** 市场状态对调用的强制：吊销版本/违规下架停用，临时下架已装暂不强制 */
  marketInvokeBlock(ownerType: string, ownerId: string, pluginId: string, customRow: any): { ok: boolean; code: string; message: string } {
    if (!customRow || customRow.source_kind !== 'market') return { ok: true, code: '', message: '' };
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', pluginId);
    if (listing?.status === 'delisted') {
      return { ok: false, code: 'plugin_delisted', message: '该插件已被平台下架停用，配置与数据保留' };
    }
    const install = this.db.get(
      'SELECT * FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
      ownerType, ownerId, pluginId,
    );
    if (install?.status === 'revoked') {
      return { ok: false, code: 'version_revoked', message: '已装版本已被平台吊销停用，请升级到新版本或卸载' };
    }
    return { ok: true, code: '', message: '' };
  }

  private creditsUsedToday(ownerType: string, ownerId: string, pluginId: string): number {
    const row = this.db.get(
      `SELECT COALESCE(SUM(points),0) AS n FROM plugin_credit_usage
       WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND status='charged'
         AND substr(created_at,1,10)=substr(?,1,10)`,
      ownerType, ownerId, pluginId, now(),
    );
    return Number(row?.n ?? 0);
  }

  private dataHost(ownerType: string, ownerId: string, pluginId: string) {
    return async (method: string, args: any) => {
      const ts = now();
      if (method === 'data.get') {
        const row = this.db.get(
          `SELECT value_json FROM plugin_data WHERE owner_type=? AND owner_user_id=? AND plugin_id=?
           AND category='plugin_data' AND data_key=?`,
          ownerType, ownerId, pluginId, String(args?.key ?? ''),
        );
        return row ? parse(row.value_json, null) : null;
      }
      if (method === 'data.set') {
        const valueJson = JSON.stringify(args?.value ?? null);
        if (Buffer.byteLength(valueJson) > 64 * 1024) throw new Error('单条数据超过 64KB 上限');
        this.db.run(
          `INSERT INTO plugin_data(owner_type,owner_user_id,plugin_id,category,data_key,value_json,updated_at)
           VALUES(?,?,?,'plugin_data',?,?,?)
           ON CONFLICT(owner_type,owner_user_id,plugin_id,category,data_key)
           DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
          ownerType, ownerId, pluginId, String(args?.key ?? ''), valueJson, ts,
        );
        return { saved: true };
      }
      if (method === 'data.delete') {
        this.db.run(
          `DELETE FROM plugin_data WHERE owner_type=? AND owner_user_id=? AND plugin_id=?
           AND category='plugin_data' AND data_key=?`,
          ownerType, ownerId, pluginId, String(args?.key ?? ''),
        );
        return { deleted: true };
      }
      if (method === 'data.list') {
        const rows = this.db.all(
          `SELECT data_key, value_json FROM plugin_data WHERE owner_type=? AND owner_user_id=?
           AND plugin_id=? AND category='plugin_data' AND data_key LIKE ? ORDER BY data_key LIMIT 100`,
          ownerType, ownerId, pluginId, `${String(args?.prefix ?? '')}%`,
        );
        return rows.map((r: any) => ({ key: r.data_key, value: parse(r.value_json, null) }));
      }
      if (method === 'data.read') {
        const category = String(args?.category ?? '');
        const limit = Math.min(50, Math.max(1, Math.floor(Number(args?.limit ?? 20)) || 20));
        if (category === 'plugin_data') {
          return this.dataHost(ownerType, ownerId, pluginId)('data.list', { prefix: '' });
        }
        if (category === 'topics' || category === 'materials') {
          // owner 隔离：只读本人工作台（owner 或成员）的选题/素材
          try {
            const rows = this.db.all(
              `SELECT s.id, s.title, s.platform, s.kind, s.form, s.digest, s.likes, s.published_at, s.saved
               FROM sources s
               WHERE s.workspace_id IN (
                 SELECT id FROM workspaces WHERE owner_id=?
                 UNION SELECT workspace_id FROM members WHERE user_id=?
               ) ${category === 'materials' ? 'AND s.saved=1' : ''}
               ORDER BY s.published_at DESC LIMIT ?`,
              ownerId, ownerId, limit,
            );
            return rows;
          } catch {
            return [];
          }
        }
        if (category === 'knowledge') {
          try {
            return this.db.all(
              `SELECT provider, title, source_path, updated_at FROM knowledge_index_entries
               WHERE owner_id=? ORDER BY updated_at DESC LIMIT ?`,
              ownerId, limit,
            );
          } catch {
            return [];
          }
        }
        throw new Error(`数据类别 ${category} 未开放`);
      }
      throw new Error(`不支持的数据调用 ${method}`);
    };
  }

  /**
   * L2 脚本调用：解密原文只进沙箱；四维强制在 plugin-sandbox；
   * 成功后结算预留积分（失败不扣），使用记录与审计双落。
   */
  async invokeScript(
    manifest: any, customRow: any, capability: string, params: any,
    ownerType: string, ownerId: string,
    opts: { debug?: boolean; granted_override?: string[] } = {},
  ): Promise<any> {
    const pluginId = manifest.id;
    const fail = (code: string, message: string) => {
      this.recordUsage(ownerType, ownerId, pluginId, '', false, customRow?.owner_type ?? '', customRow?.owner_user_id ?? '');
      this.audit({
        plugin_id: pluginId, action: 'invoke', ok: false, capability,
        actor_owner_type: ownerType, actor_owner_id: ownerId, detail: { code },
      });
      return { ok: false as const, code, message };
    };
    // 脚本来源：自制走 plugin_scripts，市场走签名版本密文（先验签再解密）
    let sourceEncrypted = '';
    if (customRow?.source_kind === 'market') {
      const install = this.db.get(
        'SELECT * FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
        ownerType, ownerId, pluginId,
      );
      const versionRow = this.db.get(
        'SELECT * FROM plugin_market_versions WHERE plugin_id=? AND version=?',
        pluginId, install?.version ?? manifest.version,
      );
      if (!versionRow?.script_encrypted) return fail('script_missing', '市场脚本包缺失，已拒绝执行');
      const verify = this.verifyPackage(versionRow);
      if (!verify.ok) return fail('package_invalid', verify.message);
      sourceEncrypted = versionRow.script_encrypted;
    } else {
      const scriptRow = this.db.get(
        'SELECT * FROM plugin_scripts WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
        ownerType, ownerId, pluginId,
      );
      if (!scriptRow) return fail('script_missing', '脚本原文未保存，请重新导入并提供 script_source');
      sourceEncrypted = scriptRow.source_encrypted;
    }
    if (!this.masterKeyConfigured()) {
      return fail('master_key_missing', '主密钥 CONFIG_MASTER_KEY 未配置，脚本加密存储不可用，已明示拒绝执行');
    }
    let source = '';
    try {
      source = decryptValue(sourceEncrypted);
    } catch {
      return fail('script_decrypt_failed', '脚本解密失败（主密钥可能已变更），已拒绝执行');
    }

    const scriptDecl = manifest.script ?? {};
    const storedPerms = parse(this.host.row(pluginId, ownerId, ownerType)?.permissions_json);
    const granted = opts.granted_override ?? this.host.grantedPermissions(manifest, storedPerms, true);
    // 文件根目录：用户在详情勾选的 folder_scope/file_path 配置值
    const config = this.host.readConfig(parse(this.host.row(pluginId, ownerId, ownerType)?.config));
    const fileRoots: string[] = [];
    for (const key of scriptDecl.file_scope_keys ?? []) {
      const value = config?.[key];
      const values = Array.isArray(value) ? value : value ? [value] : [];
      for (const v of values) {
        const p = String(v ?? '').trim();
        if (p && path.isAbsolute(p)) {
          try {
            if (fs.existsSync(p)) fileRoots.push(fs.realpathSync(p));
          } catch { /* 不存在的勾选路径忽略，调用时明示无范围 */ }
        }
      }
    }
    // 非敏感配置进沙箱；敏感字段永不下发
    const publicConfig: Record<string, any> = {};
    for (const field of manifest.config_schema ?? []) {
      if (field.sensitive || field.type === 'secret') continue;
      if (config?.[field.key] !== undefined) publicConfig[field.key] = config[field.key];
    }
    const capPerRun = Math.min(
      SCRIPT_SANDBOX_LIMITS.credits_cap_per_run_max,
      Math.floor(configNumber('plugin_sandbox_credits_cap_per_run', SCRIPT_SANDBOX_LIMITS.credits_cap_per_run_default)),
      scriptDecl.credits_cap_per_run ?? Number.MAX_SAFE_INTEGER,
    );
    const capPerDay = Math.min(
      Math.floor(configNumber('plugin_sandbox_credits_cap_per_day', 500)),
      scriptDecl.credits_cap_per_day ?? Number.MAX_SAFE_INTEGER,
    );
    const timeoutMs = Math.min(
      SCRIPT_SANDBOX_LIMITS.timeout_ms_max,
      Math.floor(configNumber('plugin_sandbox_timeout_ms', SCRIPT_SANDBOX_LIMITS.timeout_ms_default)),
      scriptDecl.timeout_ms ?? Number.MAX_SAFE_INTEGER,
    );
    const memoryMb = Math.min(
      SCRIPT_SANDBOX_LIMITS.memory_mb_max,
      Math.floor(configNumber('plugin_sandbox_memory_mb', SCRIPT_SANDBOX_LIMITS.memory_mb_default)),
      scriptDecl.memory_mb ?? Number.MAX_SAFE_INTEGER,
    );

    const result = await runPluginSandbox({
      plugin_id: pluginId,
      owner_type: ownerType,
      owner_user_id: ownerId,
      source,
      input: params ?? {},
      config: publicConfig,
      declared_permissions: (manifest.permissions ?? []).map((p: any) => p.key),
      granted_permissions: granted,
      network_domains: scriptDecl.network_domains ?? [],
      file_roots: fileRoots,
      data_categories: scriptDecl.data_categories ?? [],
      credits_cap_per_run: Math.max(0, capPerRun),
      credits_cap_per_day: Math.max(0, capPerDay),
      credits_used_today: this.creditsUsedToday(ownerType, ownerId, pluginId),
      timeout_ms: Math.max(100, timeoutMs),
      memory_mb: Math.max(16, memoryMb),
      data_host: this.dataHost(ownerType, ownerId, pluginId),
      credits_reserve: async (totalReserved: number) => {
        if (ownerType !== 'user') return true;
        return this.balanceOf(ownerId) >= totalReserved;
      },
      on_violation: (kind, detail) => {
        this.violation(pluginId, ownerType, ownerId, kind, detail, customRow?.owner_type ?? '', customRow?.owner_user_id ?? '');
      },
      on_log: () => {},
    });
    if (!result.ok) return fail(result.code ?? 'script_error', result.message ?? '脚本执行失败');

    // 成功结算预留积分（失败不扣已在沙箱层保证 reserved=0）
    let creditsCharged = 0;
    if (result.credits_reserved > 0 && ownerType === 'user' && !opts.debug) {
      this.tx(() => {
        this.moveCredits(ownerId, -result.credits_reserved, 'plugin_script_spend', pluginId,
          `脚本插件「${manifest.name}」积分消耗`, { capability });
        this.db.run(
          `INSERT INTO plugin_credit_usage(id,owner_type,owner_user_id,plugin_id,kind,points,status,created_at)
           VALUES(?,?,?,?,?,?,'charged',?)`,
          randomUUID(), ownerType, ownerId, pluginId, 'script_spend', result.credits_reserved, now(),
        );
      });
      creditsCharged = result.credits_reserved;
    }
    return {
      ok: true as const,
      capability,
      data: result.output,
      credits_charged: creditsCharged,
      credits_simulated: opts.debug ? result.credits_reserved : undefined,
      duration_ms: result.duration_ms,
      logs: result.logs,
    };
  }

  /**
   * 按次扣分包装：调用前查开关/余额，成功才扣（作者收益含抽成），
   * 失败不扣；会员/买断/试用/免费不走按次。幂等键防重放重复扣。
   */
  async chargePerUseAfterSuccess(
    manifest: any, ownerType: string, ownerId: string,
    grantSource: string, idempotencyKey = '',
  ): Promise<{ charged: number; message: string }> {
    const pricing = normalizePricing(manifest.pricing);
    if (pricing.mode !== 'per_use' || grantSource !== 'per_use') return { charged: 0, message: '' };
    const points = pricing.per_use_points ?? 0;
    if (points <= 0 || ownerType !== 'user') return { charged: 0, message: '' };
    if (idempotencyKey) {
      const existing = this.db.get(
        `SELECT * FROM plugin_credit_usage WHERE owner_type=? AND owner_user_id=? AND plugin_id=?
         AND kind='per_use' AND idempotency_key=? AND status='charged'`,
        ownerType, ownerId, manifest.id, idempotencyKey,
      );
      if (existing) return { charged: 0, message: '幂等键已扣过，不重复扣' };
    }
    const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', manifest.id);
    const cfg = this.marketConfig();
    const isSelf = listing && listing.author_owner_type === ownerType && listing.author_owner_id === ownerId;
    const commission = listing?.is_builtin || isSelf ? 0 : Math.floor(points * cfg.commission_rate_percent / 100);
    const authorPoints = isSelf ? 0 : points - commission;
    this.tx(() => {
      this.moveCredits(ownerId, -points, 'plugin_per_use', manifest.id,
        `按次使用插件「${manifest.name}」`, { per_use_points: points });
      this.db.run(
        `INSERT INTO plugin_credit_usage(id,owner_type,owner_user_id,plugin_id,kind,points,status,idempotency_key,created_at)
         VALUES(?,?,?,?,?,?,'charged',?,?)`,
        randomUUID(), ownerType, ownerId, manifest.id, 'per_use', points, idempotencyKey, now(),
      );
      if (listing && !listing.is_builtin && authorPoints > 0 && listing.author_owner_id) {
        this.authorLedger(
          listing.author_owner_type, listing.author_owner_id, manifest.id, '',
          'per_use', authorPoints,
          idempotencyKey ? `per_use:${ownerType}:${ownerId}:${manifest.id}:${idempotencyKey}` : `per_use:${randomUUID()}`,
          { per_use_points: points, commission_points: commission },
        );
      }
    });
    return { charged: points, message: `按次扣 ${points} 积分` };
  }

  /** 按次调用前检查：开关/主密钥/余额（余额不足明示不调用不扣费） */
  perUsePrecheck(manifest: any, ownerType: string, ownerId: string, grantSource: string) {
    const pricing = normalizePricing(manifest.pricing);
    if (pricing.mode !== 'per_use' || grantSource !== 'per_use') return { ok: true, message: '' };
    const cfg = this.marketConfig();
    if (!cfg.paid_ready) return { ok: false, message: cfg.paid_block_reason };
    const points = pricing.per_use_points ?? 0;
    if (ownerType === 'user' && this.balanceOf(ownerId) < points) {
      return { ok: false, message: `积分余额不足：按次需 ${points}，余额 ${this.balanceOf(ownerId)}（不调用不扣费）` };
    }
    return { ok: true, message: '' };
  }

  // ── 前端契约别名支撑（usePluginMarket / usePluginMarketAdmin 形态） ──
  reportView(r: any) {
    return {
      id: r.id, plugin_id: r.plugin_id, plugin_name: r.plugin_name ?? null,
      reason_type: r.kind === 'infringement' ? 'copyright' : 'report', kind: r.kind,
      detail: r.reason, proof_ref: r.evidence, status: r.status,
      status_label: ({ open: '待处理', temp_delisted: '已临时下架·待申诉', appealed: '申诉处理中', restored: '已恢复上架', dismissed: '投诉未成立', banned: '作者已封禁' } as any)[r.status] ?? r.status,
      resolution: r.decision, author_response: r.author_response,
      revenue_frozen: !!r.revenue_frozen, created_at: r.created_at, updated_at: r.updated_at,
    };
  }
  myReports(ownerType: string, ownerId: string) {
    this.ensureTables();
    const rows = this.db.all(
      `SELECT r.*, l.name AS plugin_name FROM plugin_market_reports r
       LEFT JOIN plugin_market_listings l ON l.plugin_id=r.plugin_id
       WHERE r.reporter_owner_type=? AND r.reporter_owner_id=? ORDER BY r.created_at DESC LIMIT 100`,
      ownerType, ownerId);
    return { items: rows.map((r: any) => this.reportView(r)) };
  }
  authorComplaints(ownerType: string, ownerId: string) {
    this.ensureTables();
    const rows = this.db.all(
      `SELECT r.*, l.name AS plugin_name FROM plugin_market_reports r
       JOIN plugin_market_listings l ON l.plugin_id=r.plugin_id
       WHERE l.author_owner_type=? AND l.author_owner_id=? ORDER BY r.created_at DESC LIMIT 100`,
      ownerType, ownerId);
    return { items: rows.map((r: any) => this.reportView(r)) };
  }
  authorMine(ownerType: string, ownerId: string) {
    this.ensureTables();
    const customs = this.db.all(
      `SELECT * FROM plugin_custom_manifests WHERE owner_type=? AND owner_user_id=? AND source_kind IN ('custom','self')
       ORDER BY updated_at DESC`, ownerType, ownerId);
    return { items: customs.map((c: any) => {
      const m = parse(c.manifest_json);
      const listing = this.db.get('SELECT * FROM plugin_market_listings WHERE plugin_id=?', c.plugin_id);
      const pending = this.db.get(
        "SELECT * FROM plugin_market_versions WHERE plugin_id=? AND status='pending_review' ORDER BY submitted_at DESC LIMIT 1", c.plugin_id);
      const rejected = this.db.get(
        "SELECT * FROM plugin_market_versions WHERE plugin_id=? AND status='rejected' ORDER BY submitted_at DESC LIMIT 1", c.plugin_id);
      const stats = listing ? this.listingStats(c.plugin_id) : { install_count: null, rating_avg: null };
      return {
        plugin_id: c.plugin_id, name: m.name ?? c.plugin_id, version: m.version ?? null,
        runtime_kind: m.entry?.kind === 'script' ? 'script' : 'declarative',
        review_status: pending ? 'pending' : listing?.status === 'approved' ? 'approved' : rejected ? 'rejected' : 'draft',
        review_note: rejected?.review_note ?? null, listed: listing?.status === 'approved',
        install_count: stats.install_count, rating_avg: stats.rating_avg,
        pricing: m.pricing ? normalizePricing(m.pricing) : null,
        price_types: derivePriceTypes(normalizePricing(m.pricing)),
        manifest: this.sanitizeManifest(m),
        // 脚本原文不回传前端（§6.2）：编辑面只给声明，code 为空明示
        script: m.entry?.kind === 'script' ? { language: 'javascript', code: '', entry: 'main' } : undefined,
        sandbox_limits: m.script ? {
          timeout_ms: m.script.timeout_ms ?? null, memory_mb: m.script.memory_mb ?? null,
          credits_cap_per_run: m.script.credits_cap_per_run ?? null,
          credits_cap_per_day: m.script.credits_cap_per_day ?? null,
          network_domains: m.script.network_domains ?? [],
        } : null,
        updated_at: c.updated_at,
      };
    }) };
  }
  authorEarnings(ownerType: string, ownerId: string) {
    const acct = this.authorAccountView(ownerType, ownerId);
    const pool = acct.ledger.find((l: any) => l.kind === 'member_pool');
    return {
      summary: {
        points_earned_total: acct.pending_points + acct.settled_points_total,
        points_pending: acct.pending_points, points_settled: acct.settled_points_total,
        member_pool_points: pool?.delta_pending ?? 0,
      },
      items: acct.ledger.map((l: any) => ({
        id: l.id, plugin_id: l.plugin_id, kind: l.kind, kind_label: l.kind,
        points: l.delta_pending, status: 'pending', created_at: l.created_at,
      })),
      member_pool: pool ? { period: pool.month, my_points: pool.delta_pending } : null,
      account: acct,
    };
  }
  async debugScript(ownerType: string, ownerId: string, pluginId: string, input: any) {
    this.ensureTables();
    const row = this.host.customRow(pluginId, ownerId, ownerType);
    if (!row || row.source_kind === 'market') {
      return { ok: false as const, code: 'not_found', message: '脚本插件不存在或不是你自制的', logs: [] as string[] };
    }
    const manifest = parse(row.manifest_json);
    if (manifest?.entry?.kind !== 'script') {
      return { ok: false as const, code: 'not_script', message: '该插件不是脚本插件', logs: [] as string[] };
    }
    // 调试=作者自用：按声明权限放行、积分只模拟不真扣（明示 credits_simulated）
    const r = await this.invokeScript(manifest, row, 'debug', input ?? {}, ownerType, ownerId,
      { debug: true, granted_override: (manifest.permissions ?? []).map((x: any) => x.key) });
    if (!r.ok) return { ok: false as const, code: r.code, message: r.message, logs: [] as string[] };
    return {
      ok: true as const, logs: r.logs, result: r.data,
      credits_simulated: r.credits_simulated ?? 0,
      message: '沙箱调试完成（积分仅模拟、未真扣）',
    };
  }
  adminProducts() {
    this.ensureTables(); this.seedBuiltinMarket();
    const rows = this.db.all('SELECT * FROM plugin_market_listings ORDER BY updated_at DESC');
    return { items: rows.map((l: any) => {
      const stats = this.listingStats(l.plugin_id);
      const versions = this.db.all(
        'SELECT version,status,reviewed_at FROM plugin_market_versions WHERE plugin_id=? ORDER BY submitted_at DESC', l.plugin_id);
      return {
        plugin_id: l.plugin_id, name: l.name,
        author_label: l.is_builtin ? '平台内置' : (l.author_name || l.author_owner_id),
        version: l.current_version || null, review_status: l.status,
        listed: l.status === 'approved', install_count: stats.install_count,
        rating_avg: stats.rating_avg,
        price_types: derivePriceTypes(normalizePricing(parse(l.pricing_json))),
        versions: versions.map((x: any) => ({ version: x.version, revoked: x.status === 'revoked', released_at: x.reviewed_at })),
      };
    }) };
  }
  adminSettlements() {
    this.ensureTables();
    const cfg = this.marketConfig();
    const orders = this.db.get(
      "SELECT COUNT(*) AS c, COALESCE(SUM(price_points),0) AS volume, COALESCE(SUM(commission_points),0) AS commission FROM plugin_orders WHERE status='paid'");
    const pending = this.db.get('SELECT COALESCE(SUM(pending_points),0) AS p FROM plugin_author_accounts');
    const poolRun = this.db.get('SELECT * FROM plugin_member_pool_runs ORDER BY created_at DESC LIMIT 1');
    const poolDetail = poolRun ? parse(poolRun.detail_json) : null;
    const items = this.db.all('SELECT * FROM plugin_author_ledger ORDER BY created_at DESC LIMIT 100');
    return {
      summary: {
        paid_enabled: cfg.paid_enabled, orders_count: Number(orders?.c ?? 0),
        points_volume: Number(orders?.volume ?? 0), commission_points: Number(orders?.commission ?? 0),
        pending_settlement_points: Number(pending?.p ?? 0),
      },
      member_pool: poolRun ? {
        period: poolRun.month, pool_points_total: poolRun.pool_points,
        distributed_points: poolDetail?.distributed_points ?? null,
        author_count: poolDetail?.author_count ?? null,
      } : null,
      items: items.map((l: any) => ({
        id: l.id, author_label: l.author_owner_id, plugin_name: l.plugin_id,
        kind_label: l.kind, points: l.delta_pending, status: 'pending', created_at: l.created_at,
      })),
    };
  }
}
