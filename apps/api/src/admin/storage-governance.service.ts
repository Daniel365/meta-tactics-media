import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';

/**
 * 存储治理（边界项 6）：用量盘点 / 配额 / 临时文件清理。
 *
 * 现有落盘布局（2026-12-21 盘点，均为 apps/api/data 下，DATABASE_PATH
 * 指向别处时 resources/digital-human 跟随其目录、其余服务仍写 ../../data，
 * 因此这里双根扫描并去重，口径不一致本身在 CHANGES.md 标注待统一）：
 *   production/<ws>/            成片 mp4/srt/剪映 zip；.work/<job>/ 渲染中间文件
 *   publish/<ws>/               封面与小红书图卡 PNG（cover/publish 共用）
 *   digital-human/<ws|_global>/ 数字人形象图
 *   resources/                  去水印原片下载 + <id>-cover.bin 封面缓存（平铺，
 *                               靠 resource_downloads.file_path / id 归属工作台）
 *   intake-uploads/             上传转写临时文件（任务 finally 自删，残留即孤儿）
 *   app.db(+wal/shm/bak)        SQLite 主库
 *
 * 安全边界：
 * - 清理只允许「临时/过期」三类：intake-uploads 残留、production .work
 *   中间文件、已知目录下的 *.tmp/*.part/*.partial/*.crdownload，且都必须
 *   超过保留天数。成片/封面/形象图/下载原片/数据库永不进候选集。
 * - 执行清理必须带 dry-run 返回的 plan_token（候选集指纹），文件集变了
 *   就拒绝，要求重新预览；删除前逐个复核路径在数据根内且仍符合候选谓词。
 * - 配额本批只做治理与超限标记，不拦截上传/生成（拦截需逐个改写入方，
 *   不在边界项范围内），避免误伤正在跑的流水线。
 */

export type StorageCategory =
  | 'production'
  | 'publish'
  | 'digital-human'
  | 'resources'
  | 'images'
  | 'intake-uploads'
  | 'database'
  | 'other';

const CATEGORY_LABELS: Record<StorageCategory, string> = {
  production: '成片产物',
  publish: '封面与图卡',
  'digital-human': '数字人形象图',
  resources: '资源下载原片',
  images: '转存图片（自有存储）',
  'intake-uploads': '上传转写临时文件',
  database: '数据库',
  other: '其他文件',
};

const WORKSPACE_CATEGORIES = new Set<StorageCategory>(['production', 'publish', 'digital-human']);
const TEMP_EXTS = new Set(['.tmp', '.part', '.partial', '.crdownload']);
const TYPE_BY_EXT: Record<string, string> = {
  mp4: 'video', mov: 'video', webm: 'video', m4v: 'video', mkv: 'video',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', bin: 'image',
  mp3: 'audio', m4a: 'audio', wav: 'audio', aac: 'audio',
  srt: 'subtitle', vtt: 'subtitle',
  zip: 'archive',
  db: 'database', wal: 'database', shm: 'database', bak: 'database',
  json: 'data', txt: 'data', html: 'data', md: 'data',
};

interface FileEntry {
  /** 相对数据根的路径（展示与 plan_token 用，不回绝对路径） */
  rel: string;
  abs: string;
  rootIndex: number;
  category: StorageCategory;
  workspaceId: string | null;
  bytes: number;
  mtimeMs: number;
  type: string;
  /** 是否落在 production/<ws>/.work/ 渲染中间目录 */
  inWorkDir: boolean;
}

export interface CleanupCandidate {
  rel: string;
  category: StorageCategory;
  workspace_id: string | null;
  bytes: number;
  modified_at: string;
  reason: string;
}

const now = () => new Date().toISOString();
const GB = 1024 * 1024 * 1024;

@Injectable()
export class StorageGovernanceService {
  private readonly logger = new Logger(StorageGovernanceService.name);
  private tableReady = false;

  constructor(private readonly db: StorageService) {}

  /* ---------------------------------------------------------- 数据根 */

  /** 双根：DATABASE_PATH 目录 + 代码相对 ../../data，去重后保留顺序 */
  private roots(): string[] {
    const candidates: string[] = [];
    if (process.env.DATABASE_PATH) {
      candidates.push(path.dirname(path.resolve(process.env.DATABASE_PATH)));
    }
    candidates.push(path.resolve(__dirname, '../../data'));
    return [...new Set(candidates)];
  }

  /* ---------------------------------------------------------- 配额表 */

  private get dbReady() {
    try {
      return !!this.db?.db;
    } catch {
      return false;
    }
  }

  /** 惰性建表（与 ConfigService/AdminService 同模式）：配额与治理参数存 DB */
  private ensureTables() {
    if (this.tableReady || !this.dbReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS storage_governance_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_by TEXT,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS storage_quotas (
        workspace_id TEXT PRIMARY KEY,
        quota_bytes INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT,
        updated_at TEXT
      );
    `);
    this.tableReady = true;
  }

  private configNumber(key: string, fallback: number): number {
    if (!this.dbReady) return fallback;
    this.ensureTables();
    const row = this.db.get<{ value: string }>(
      'SELECT value FROM storage_governance_config WHERE key = ?',
      key,
    );
    const n = Number(row?.value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  private setConfigNumber(key: string, value: number, updatedBy: string) {
    this.ensureTables();
    this.db.run(
      `INSERT INTO storage_governance_config (key,value,updated_by,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
      key,
      String(value),
      updatedBy,
      now(),
    );
  }

  /** 配额口径：0 = 不限。global 管全站，default_workspace 管未单独设定的工作台 */
  quotas() {
    const perWorkspace: Record<string, number> = {};
    if (this.dbReady) {
      this.ensureTables();
      for (const row of this.db.all<{ workspace_id: string; quota_bytes: number }>(
        'SELECT workspace_id, quota_bytes FROM storage_quotas',
      )) {
        perWorkspace[row.workspace_id] = Number(row.quota_bytes) || 0;
      }
    }
    return {
      global_quota_bytes: this.configNumber('global_quota_bytes', 0),
      default_workspace_quota_bytes: this.configNumber('default_workspace_quota_bytes', 0),
      temp_retention_days: Math.max(1, this.configNumber('temp_retention_days', 7)),
      per_workspace: perWorkspace,
    };
  }

  setQuota(input: {
    scope: string;
    workspace_id?: string;
    quota_bytes: number;
    updated_by: string;
  }) {
    const quota = Number(input.quota_bytes);
    if (!Number.isFinite(quota) || quota < 0 || quota > 100 * 1024 * GB) {
      throw new BadRequestException('配额字节数无效（0 = 不限）');
    }
    if (!this.dbReady) throw new BadRequestException('数据库尚未就绪，稍后再试');
    this.ensureTables();
    if (input.scope === 'global') {
      this.setConfigNumber('global_quota_bytes', Math.round(quota), input.updated_by);
    } else if (input.scope === 'default_workspace') {
      this.setConfigNumber('default_workspace_quota_bytes', Math.round(quota), input.updated_by);
    } else if (input.scope === 'workspace') {
      const ws = String(input.workspace_id ?? '').trim();
      if (!ws) throw new BadRequestException('请指定工作台');
      const exists = this.db.get('SELECT id FROM workspaces WHERE id = ?', ws);
      if (!exists) throw new BadRequestException('工作台不存在');
      this.db.run(
        `INSERT INTO storage_quotas (workspace_id,quota_bytes,updated_by,updated_at) VALUES (?,?,?,?)
         ON CONFLICT(workspace_id) DO UPDATE SET quota_bytes=excluded.quota_bytes, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
        ws,
        Math.round(quota),
        input.updated_by,
        now(),
      );
    } else if (input.scope === 'temp_retention_days') {
      const days = Math.round(quota);
      if (days < 1 || days > 365) throw new BadRequestException('临时文件保留天数须在 1~365 之间');
      this.setConfigNumber('temp_retention_days', days, input.updated_by);
    } else {
      throw new BadRequestException(`未知配额范围：${input.scope}`);
    }
    return this.quotas();
  }

  private effectiveWorkspaceQuota(workspaceId: string, q = this.quotas()): number {
    return q.per_workspace[workspaceId] ?? q.default_workspace_quota_bytes;
  }

  /* ---------------------------------------------------------- 扫描 */

  /** resources 平铺文件 → 工作台归属（file_path basename 与 <id>-cover.bin） */
  private resourceWorkspaceByBasename(): Map<string, string> {
    const map = new Map<string, string>();
    if (!this.dbReady) return map;
    try {
      const rows = this.db.all<{ id: string; workspace_id: string | null; file_path: string | null }>(
        'SELECT id, workspace_id, file_path FROM resource_downloads',
      );
      for (const r of rows) {
        if (!r.workspace_id) continue;
        if (r.file_path) map.set(path.basename(r.file_path), r.workspace_id);
        map.set(`${r.id}-cover.bin`, r.workspace_id);
      }
    } catch (e) {
      this.logger.warn(`resource_downloads 归属读取失败: ${(e as Error).message}`);
    }
    return map;
  }

  private classify(rel: string, resourceWs: Map<string, string>): Pick<FileEntry, 'category' | 'workspaceId' | 'inWorkDir'> {
    const parts = rel.split(path.sep).filter(Boolean);
    const head = parts[0] ?? '';
    if (parts.length === 1 && /^app\.db($|-|\.)/.test(head)) {
      return { category: 'database', workspaceId: null, inWorkDir: false };
    }
    if (head === 'production' || head === 'publish' || head === 'digital-human') {
      const sub = parts[1] ?? '';
      return {
        category: head,
        workspaceId: sub && sub !== '_global' ? sub : null,
        inWorkDir: head === 'production' && parts[2] === '.work',
      };
    }
    if (head === 'resources') {
      return {
        category: 'resources',
        workspaceId: resourceWs.get(parts[parts.length - 1]) ?? null,
        inWorkDir: false,
      };
    }
    if (head === 'images') {
      // 转存图片按内容哈希平铺、跨工作台共用，不归属单个工作台，永不进清理候选
      return { category: 'images', workspaceId: null, inWorkDir: false };
    }
    if (head === 'intake-uploads') {
      return { category: 'intake-uploads', workspaceId: null, inWorkDir: false };
    }
    return { category: 'other', workspaceId: null, inWorkDir: false };
  }

  /** 全量扫描（不跟随符号链接；单文件 stat 失败跳过，不让盘点整体挂掉） */
  private scan(): FileEntry[] {
    const resourceWs = this.resourceWorkspaceByBasename();
    const entries: FileEntry[] = [];
    const seenAbs = new Set<string>();
    this.roots().forEach((root, rootIndex) => {
      if (!fs.existsSync(root)) return;
      const walk = (dir: string) => {
        let names: string[];
        try {
          names = fs.readdirSync(dir);
        } catch {
          return;
        }
        for (const name of names) {
          const abs = path.join(dir, name);
          let st: fs.Stats;
          try {
            st = fs.lstatSync(abs);
          } catch {
            continue;
          }
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) {
            walk(abs);
            continue;
          }
          if (!st.isFile()) continue;
          const resolved = path.resolve(abs);
          if (seenAbs.has(resolved)) continue;
          seenAbs.add(resolved);
          const rel = path.relative(root, abs);
          const ext = path.extname(name).toLowerCase().replace(/^\./, '');
          entries.push({
            rel,
            abs,
            rootIndex,
            bytes: st.size,
            mtimeMs: st.mtimeMs,
            type: TYPE_BY_EXT[ext] ?? 'other',
            ...this.classify(rel, resourceWs),
          });
        }
      };
      walk(root);
    });
    return entries;
  }

  private workspaceNames(): Map<string, string> {
    const map = new Map<string, string>();
    if (!this.dbReady) return map;
    try {
      for (const r of this.db.all<{ id: string; name: string | null }>('SELECT id, name FROM workspaces')) {
        map.set(r.id, r.name ?? r.id);
      }
    } catch {
      /* 工作台表未就绪时只回 id */
    }
    return map;
  }

  /* ---------------------------------------------------------- 用量 */

  overview() {
    const entries = this.scan();
    const q = this.quotas();
    const names = this.workspaceNames();

    const byCategory = new Map<StorageCategory, { bytes: number; files: number }>();
    const byType = new Map<string, { bytes: number; files: number }>();
    const byWorkspace = new Map<string, { bytes: number; files: number; byCategory: Map<string, number> }>();
    let totalBytes = 0;
    let unattributedBytes = 0;

    for (const e of entries) {
      totalBytes += e.bytes;
      const cat = byCategory.get(e.category) ?? { bytes: 0, files: 0 };
      cat.bytes += e.bytes;
      cat.files += 1;
      byCategory.set(e.category, cat);
      const t = byType.get(e.type) ?? { bytes: 0, files: 0 };
      t.bytes += e.bytes;
      t.files += 1;
      byType.set(e.type, t);
      if (e.workspaceId) {
        const w = byWorkspace.get(e.workspaceId) ?? { bytes: 0, files: 0, byCategory: new Map() };
        w.bytes += e.bytes;
        w.files += 1;
        w.byCategory.set(e.category, (w.byCategory.get(e.category) ?? 0) + e.bytes);
        byWorkspace.set(e.workspaceId, w);
      } else {
        unattributedBytes += e.bytes;
      }
    }

    const workspaces = [...byWorkspace.entries()]
      .map(([id, w]) => {
        const quota = this.effectiveWorkspaceQuota(id, q);
        return {
          workspace_id: id,
          workspace_name: names.get(id) ?? id,
          known_workspace: names.has(id),
          bytes: w.bytes,
          files: w.files,
          quota_bytes: quota,
          quota_source: q.per_workspace[id] !== undefined ? 'workspace' : 'default',
          over_quota: quota > 0 && w.bytes > quota,
          usage_percent: quota > 0 ? Math.round((w.bytes / quota) * 1000) / 10 : null,
          by_category: [...w.byCategory.entries()].map(([category, bytes]) => ({ category, bytes })),
        };
      })
      .sort((a, b) => b.bytes - a.bytes);

    return {
      scanned_at: now(),
      roots: this.roots().map((r, i) => ({ index: i, label: `data 根 ${i + 1}（${path.basename(r)}）` })),
      total_bytes: totalBytes,
      total_files: entries.length,
      unattributed_bytes: unattributedBytes,
      global_quota_bytes: q.global_quota_bytes,
      global_over_quota: q.global_quota_bytes > 0 && totalBytes > q.global_quota_bytes,
      quotas: q,
      by_category: (Object.keys(CATEGORY_LABELS) as StorageCategory[])
        .map((category) => ({
          category,
          label: CATEGORY_LABELS[category],
          workspace_scoped: WORKSPACE_CATEGORIES.has(category),
          bytes: byCategory.get(category)?.bytes ?? 0,
          files: byCategory.get(category)?.files ?? 0,
        }))
        .sort((a, b) => b.bytes - a.bytes),
      by_type: [...byType.entries()]
        .map(([type, v]) => ({ type, bytes: v.bytes, files: v.files }))
        .sort((a, b) => b.bytes - a.bytes),
      by_workspace: workspaces,
      largest_files: [...entries]
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 20)
        .map((e) => ({
          rel: e.rel,
          category: e.category,
          workspace_id: e.workspaceId,
          bytes: e.bytes,
          modified_at: new Date(e.mtimeMs).toISOString(),
        })),
      cleanup_policy: {
        temp_retention_days: q.temp_retention_days,
        eligible: [
          'intake-uploads/ 上传转写残留（超过保留天数）',
          'production/<ws>/.work/ 渲染中间文件（超过保留天数）',
          '已知目录下 *.tmp/*.part/*.partial/*.crdownload（超过保留天数）',
        ],
        never: ['成片与字幕', '封面与图卡', '数字人形象图', '资源下载原片', '数据库文件'],
      },
    };
  }

  /** 前台只读：某工作台自己的用量（WorkspaceGuard 已校验成员身份） */
  workspaceUsage(workspaceId: string) {
    const entries = this.scan().filter((e) => e.workspaceId === workspaceId);
    const q = this.quotas();
    const quota = this.effectiveWorkspaceQuota(workspaceId, q);
    const bytes = entries.reduce((s, e) => s + e.bytes, 0);
    const byCategory = new Map<string, { bytes: number; files: number }>();
    for (const e of entries) {
      const c = byCategory.get(e.category) ?? { bytes: 0, files: 0 };
      c.bytes += e.bytes;
      c.files += 1;
      byCategory.set(e.category, c);
    }
    return {
      workspace_id: workspaceId,
      bytes,
      files: entries.length,
      quota_bytes: quota,
      over_quota: quota > 0 && bytes > quota,
      usage_percent: quota > 0 ? Math.round((bytes / quota) * 1000) / 10 : null,
      by_category: [...byCategory.entries()].map(([category, v]) => ({
        category,
        label: CATEGORY_LABELS[category as StorageCategory] ?? category,
        bytes: v.bytes,
        files: v.files,
      })),
      scanned_at: now(),
    };
  }

  /* ---------------------------------------------------------- 清理 */

  private candidateReason(e: FileEntry, cutoffMs: number): string | null {
    if (e.mtimeMs > cutoffMs) return null;
    if (e.category === 'intake-uploads') return '上传转写临时文件残留';
    if (e.inWorkDir) return '成片渲染中间文件';
    const ext = path.extname(e.rel).toLowerCase();
    if (TEMP_EXTS.has(ext) && e.category !== 'database' && e.category !== 'other') {
      return '未完成的临时/下载分片文件';
    }
    return null;
  }

  private cleanupPlan(retentionDays: number) {
    const days = Math.min(365, Math.max(1, Math.round(retentionDays) || this.quotas().temp_retention_days));
    const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
    const picked: Array<{ entry: FileEntry; reason: string }> = [];
    for (const e of this.scan()) {
      const reason = this.candidateReason(e, cutoffMs);
      if (reason) picked.push({ entry: e, reason });
    }
    picked.sort((a, b) => b.entry.bytes - a.entry.bytes);
    const fingerprint = createHash('sha256')
      .update(
        picked
          .map((p) => `${p.entry.rootIndex}:${p.entry.rel}:${p.entry.bytes}:${Math.round(p.entry.mtimeMs)}`)
          .sort()
          .join('\n') + `|days=${days}`,
      )
      .digest('hex')
      .slice(0, 32);
    return { days, cutoffMs, picked, planToken: fingerprint };
  }

  /** dry-run：只预览不删。plan_token 绑定候选集，执行时必须原样带回 */
  cleanupDryRun(retentionDays?: number) {
    const plan = this.cleanupPlan(retentionDays ?? this.quotas().temp_retention_days);
    const candidates: CleanupCandidate[] = plan.picked.slice(0, 200).map((p) => ({
      rel: p.entry.rel,
      category: p.entry.category,
      workspace_id: p.entry.workspaceId,
      bytes: p.entry.bytes,
      modified_at: new Date(p.entry.mtimeMs).toISOString(),
      reason: p.reason,
    }));
    return {
      dry_run: true,
      retention_days: plan.days,
      cutoff: new Date(plan.cutoffMs).toISOString(),
      plan_token: plan.planToken,
      total_files: plan.picked.length,
      total_bytes: plan.picked.reduce((s, p) => s + p.entry.bytes, 0),
      candidates,
      candidates_truncated: plan.picked.length > candidates.length,
    };
  }

  /**
   * 执行清理：plan_token 必须与当前候选集指纹一致（预览后文件集变了就
   * 拒绝，防「预览 A、删掉 B」）；逐文件复核根目录与候选谓词后才 unlink。
   */
  cleanupExecute(input: { plan_token: string; retention_days?: number }) {
    const plan = this.cleanupPlan(input.retention_days ?? this.quotas().temp_retention_days);
    if (!input.plan_token || input.plan_token !== plan.planToken) {
      throw new BadRequestException('清理计划已变化（文件集与预览不一致），请重新 dry-run 预览后再执行');
    }
    const roots = this.roots();
    let deletedFiles = 0;
    let deletedBytes = 0;
    const failures: Array<{ rel: string; error: string }> = [];
    for (const p of plan.picked) {
      const root = roots[p.entry.rootIndex];
      const resolved = path.resolve(p.entry.abs);
      // 纵深防御：目标必须在对应数据根之内，且仍满足候选谓词
      if (!resolved.startsWith(path.resolve(root) + path.sep)) {
        failures.push({ rel: p.entry.rel, error: '路径不在数据根内，已跳过' });
        continue;
      }
      if (!this.candidateReason(p.entry, plan.cutoffMs)) continue;
      try {
        fs.unlinkSync(resolved);
        deletedFiles += 1;
        deletedBytes += p.entry.bytes;
      } catch (e) {
        failures.push({ rel: p.entry.rel, error: (e as Error).message });
      }
    }
    this.logger.warn(`storage cleanup: deleted ${deletedFiles} files, ${deletedBytes} bytes, failures ${failures.length}`);
    return {
      dry_run: false,
      retention_days: plan.days,
      deleted_files: deletedFiles,
      deleted_bytes: deletedBytes,
      failures,
    };
  }
}
