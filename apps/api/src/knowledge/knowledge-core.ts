/**
 * 知识库对接 P0 · 纯逻辑层（无 Nest 依赖，可单测直接 import）。
 * 三方能力都在这里以普通函数实现：Obsidian 本地文件、飞书 lark-cli 固定 argv
 * 构造与输出解析、ima OpenAPI 客户端（fetch 可注入 mock）。
 * 服务层（knowledge.service.ts）只做鉴权/owner 隔离/配置与回执落库/审计，
 * 将来渠道适配器（MCP/CLI/IM）套同一服务层，不返工。
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type KnowledgeProvider = 'obsidian' | 'feishu' | 'ima';
export const KNOWLEDGE_PROVIDERS: KnowledgeProvider[] = ['obsidian', 'feishu', 'ima'];

export interface KnowledgePermissions { read: boolean; import: boolean; write: boolean }
export const DEFAULT_PERMISSIONS: KnowledgePermissions = { read: true, import: false, write: false };

export class KnowledgeError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function isProvider(v: unknown): v is KnowledgeProvider {
  return KNOWLEDGE_PROVIDERS.includes(String(v ?? '') as KnowledgeProvider);
}
export function requireProvider(v: unknown): KnowledgeProvider {
  if (!isProvider(v)) throw new KnowledgeError(400, `不支持的知识来源：${String(v ?? '')}（仅 obsidian/feishu/ima）`);
  return v;
}

export const SAVED_FROM_BY_PROVIDER: Record<KnowledgeProvider, string> = {
  obsidian: 'knowledge_obsidian',
  feishu: 'knowledge_feishu',
  ima: 'knowledge_ima',
};

/**
 * 分级授权服务层强制：enabled 关全部拒绝；read 关不能 search，
 * import 关不能 import，write 关不能 export。默认三方 disabled。
 */
export function assertConnectorAction(
  connector: { provider: KnowledgeProvider; enabled: boolean; permissions: KnowledgePermissions } | null,
  action: 'search' | 'import' | 'export',
): void {
  const label = { obsidian: 'Obsidian', feishu: '飞书', ima: 'ima' }[connector?.provider ?? 'obsidian'];
  if (!connector || !connector.enabled) {
    throw new KnowledgeError(403, `${label} 未启用：请先在连接中心开启并完成配置`);
  }
  const need = action === 'search' ? 'read' : action === 'import' ? 'import' : 'write';
  if (!connector.permissions[need]) {
    const what = action === 'search' ? '只读检索' : action === 'import' ? '导入落库' : '回写导出';
    throw new KnowledgeError(403, `${label} 未授予「${what}」权限：请在连接中心单独开启该级授权`);
  }
}

export function normalizePermissions(input: any, base: KnowledgePermissions = DEFAULT_PERMISSIONS): KnowledgePermissions {
  const p = input && typeof input === 'object' ? input : {};
  return {
    read: typeof p.read === 'boolean' ? p.read : base.read,
    import: typeof p.import === 'boolean' ? p.import : base.import,
    write: typeof p.write === 'boolean' ? p.write : base.write,
  };
}

/** 配置白名单清洗：只收契约字段（全下划线），其余一律丢弃，不信前端多塞的键 */
export function sanitizeConfig(provider: KnowledgeProvider, input: any): Record<string, any> {
  const c = input && typeof input === 'object' ? input : {};
  const str = (v: any, max = 500) => String(v ?? '').trim().slice(0, max);
  if (provider === 'obsidian') {
    const folders = Array.isArray(c.read_folders) ? c.read_folders : [];
    return {
      vault_path: str(c.vault_path, 1000),
      read_folders: [...new Set(folders.map((f: any) => str(f, 300)).filter(Boolean))].slice(0, 50),
      export_folder: str(c.export_folder, 300) || '元弈梦媒',
    };
  }
  if (provider === 'feishu') {
    return {
      lark_cli_path: str(c.lark_cli_path, 1000),
      target_folder_token: str(c.target_folder_token, 200),
    };
  }
  return {
    client_id: str(c.client_id, 300),
    api_key: str(c.api_key, 500),
    target_knowledge_base_id: str(c.target_knowledge_base_id, 200),
  };
}

export function maskSecret(value: string): string {
  const v = String(value ?? '');
  if (!v) return '';
  if (v.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, v.length - 4))}${v.slice(-4)}`;
}

export const sha256 = (s: string) => createHash('sha256').update(String(s), 'utf8').digest('hex');
export const clampLimit = (v: any, def = 20, max = 50) => {
  const n = Math.floor(Number(v) || def);
  return Math.max(1, Math.min(max, n));
};
export function excerptOf(text: string, query: string, len = 220): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = query ? clean.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (idx < 0) return clean.slice(0, len);
  const start = Math.max(0, idx - 60);
  return (start > 0 ? '…' : '') + clean.slice(start, start + len);
}

/* ------------------------------------------------------------------ */
/* Obsidian：本地 Markdown 文件。只读勾选范围、只写专用导出文件夹，     */
/* 绝不改 read_folders 里的手写笔记、不碰 .obsidian 配置目录。          */
/* ------------------------------------------------------------------ */

export function validateVaultPath(vaultPath: string): string {
  const p = String(vaultPath ?? '').trim();
  if (!p) throw new KnowledgeError(400, 'Obsidian vault 路径未配置：请在连接中心填写 vault 文件夹路径');
  if (!path.isAbsolute(p)) throw new KnowledgeError(400, 'Obsidian vault 路径必须是绝对路径');
  let stat: fs.Stats;
  try { stat = fs.statSync(p); } catch { throw new KnowledgeError(400, `Obsidian vault 路径不存在：${p}`); }
  if (!stat.isDirectory()) throw new KnowledgeError(400, `Obsidian vault 路径不是文件夹：${p}`);
  return path.resolve(p);
}

/** 相对子路径校验：禁绝对路径、禁 .. 穿越、禁 .obsidian，解析后必须仍在 vault 内 */
export function resolveInsideVault(vault: string, rel: string, what = '文件夹'): string {
  const raw = String(rel ?? '').trim().replace(/\\/g, '/');
  if (!raw || raw === '.') throw new KnowledgeError(400, `${what}不能为空`);
  if (path.isAbsolute(raw)) throw new KnowledgeError(400, `${what}必须是 vault 内的相对路径：${rel}`);
  const segments = raw.split('/').filter((s) => s && s !== '.');
  if (segments.some((s) => s === '..')) throw new KnowledgeError(400, `${what}不允许 .. 路径穿越：${rel}`);
  if (segments.some((s) => s === '.obsidian')) throw new KnowledgeError(400, `${what}不允许指向 .obsidian 配置目录`);
  const resolved = path.resolve(vault, ...segments);
  if (resolved !== vault && !resolved.startsWith(vault + path.sep)) {
    throw new KnowledgeError(400, `${what}超出了 vault 范围：${rel}`);
  }
  return resolved;
}

export function validateReadFolders(vault: string, folders: string[]): string[] {
  return (folders ?? []).map((f) => {
    const abs = resolveInsideVault(vault, f, '只读范围文件夹');
    let stat: fs.Stats;
    try { stat = fs.statSync(abs); } catch { throw new KnowledgeError(400, `只读范围文件夹不存在：${f}`); }
    if (!stat.isDirectory()) throw new KnowledgeError(400, `只读范围不是文件夹：${f}`);
    return abs;
  });
}

/** 供配置页勾选读范围：列 vault 内文件夹（相对路径，排除 .obsidian 与隐藏目录） */
export function listVaultFolders(vaultPath: string, maxDepth = 3, cap = 500): string[] {
  const vault = validateVaultPath(vaultPath);
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= cap) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      out.push(path.relative(vault, abs).split(path.sep).join('/'));
      walk(abs, depth + 1);
      if (out.length >= cap) return;
    }
  };
  walk(vault, 1);
  return out;
}

/**
 * 探测本机已登记的 vault（只读 Obsidian 应用配置的 vault 列表，
 * 只取路径与名称，不读任何笔记正文）。供配置页默认填入。
 */
export function detectVaults(homeDir: string = os.homedir()): Array<{ name: string; path: string }> {
  const candidates = [
    path.join(homeDir, 'Library', 'Application Support', 'obsidian', 'obsidian.json'),
    path.join(homeDir, '.config', 'obsidian', 'obsidian.json'),
  ];
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const vaults = parsed?.vaults && typeof parsed.vaults === 'object' ? Object.values(parsed.vaults) : [];
      const out = vaults
        .map((v: any) => String(v?.path ?? '').trim())
        .filter(Boolean)
        .filter((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } })
        .map((p) => ({ name: path.basename(p), path: p }));
      if (out.length) return out;
    } catch { /* 配置不存在/损坏：诚实返回空，不猜 */ }
  }
  return [];
}

export interface Frontmatter { data: Record<string, any>; body: string }
export function parseFrontmatter(text: string): Frontmatter {
  const raw = String(text ?? '');
  if (!raw.startsWith('---')) return { data: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end < 0) return { data: {}, body: raw };
  const head = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\r?\n/, '');
  const data: Record<string, any> = {};
  let listKey = '';
  for (const line of head.split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) { (data[listKey] as string[]).push(unquoteYaml(item[1].trim())); continue; }
    const m = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!m) continue;
    const [, key, value] = m;
    if (value.trim() === '') { data[key] = []; listKey = key; continue; }
    listKey = '';
    if (value.trim().startsWith('[')) {
      data[key] = value.trim().replace(/^\[|\]$/g, '').split(',').map((s) => unquoteYaml(s.trim())).filter(Boolean);
    } else {
      data[key] = unquoteYaml(value.trim());
    }
  }
  for (const k of Object.keys(data)) if (Array.isArray(data[k]) && !data[k].length && k !== 'tags') data[k] = '';
  return { data, body };
}
function unquoteYaml(v: string): string {
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    try { return v.startsWith('"') ? JSON.parse(v) : v.slice(1, -1).replace(/''/g, "'"); } catch { return v.slice(1, -1); }
  }
  return v;
}
const yamlStr = (v: unknown) => JSON.stringify(String(v ?? ''));

export interface ObsidianExportMeta {
  title: string;
  source_platform?: string;
  source_url?: string;
  author?: string;
  published_at?: string;
  saved_at: string;
  saved_from: string;
  metadream_id: string;
  tags?: string[];
  data_type?: string;
  written_at?: string;
  write_rule_id?: string;
}
export function buildFrontmatter(meta: ObsidianExportMeta): string {
  const tags = (meta.tags ?? []).map(String).filter(Boolean);
  return [
    '---',
    `title: ${yamlStr(meta.title)}`,
    `source_platform: ${yamlStr(meta.source_platform ?? '')}`,
    `source_url: ${yamlStr(meta.source_url ?? '')}`,
    `author: ${yamlStr(meta.author ?? '')}`,
    `published_at: ${yamlStr(meta.published_at ?? '')}`,
    `saved_at: ${yamlStr(meta.saved_at)}`,
    `saved_from: ${yamlStr(meta.saved_from)}`,
    `metadream_id: ${yamlStr(meta.metadream_id)}`,
    tags.length ? `tags: [${tags.map(yamlStr).join(', ')}]` : 'tags: []',
    ...(meta.data_type ? [`data_type: ${yamlStr(meta.data_type)}`] : []),
    ...(meta.written_at ? [`written_at: ${yamlStr(meta.written_at)}`] : []),
    ...(meta.write_rule_id ? [`write_rule_id: ${yamlStr(meta.write_rule_id)}`] : []),
    '---',
    '',
  ].join('\n');
}

const HANDWRITTEN_HEADING = '## 我的笔记';
export function splitHandwritten(body: string): { managed: string; handwritten: string } {
  const idx = body.indexOf(`\n${HANDWRITTEN_HEADING}`);
  if (idx < 0) {
    return body.startsWith(HANDWRITTEN_HEADING)
      ? { managed: '', handwritten: body }
      : { managed: body, handwritten: '' };
  }
  return { managed: body.slice(0, idx + 1), handwritten: body.slice(idx + 1) };
}

function walkMarkdown(dir: string, cap: number, out: string[] = []): string[] {
  if (out.length >= cap) return out;
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walkMarkdown(abs, cap, out);
    else if (e.isFile() && /\.md$/i.test(e.name)) out.push(abs);
    if (out.length >= cap) return out;
  }
  return out;
}

export interface KnowledgeSearchItem {
  external_id: string; title: string; excerpt: string;
  source_url: string | null; updated_at: string | null; provider: KnowledgeProvider;
}

/** 只读扫描勾选范围：无勾选不全库扫，明示报错让用户先勾文件夹 */
export function obsidianSearch(
  config: { vault_path: string; read_folders: string[] },
  query: string,
  limit: number,
): KnowledgeSearchItem[] {
  const vault = validateVaultPath(config.vault_path);
  const folders = (config.read_folders ?? []).filter(Boolean);
  if (!folders.length) {
    throw new KnowledgeError(400, 'Obsidian 尚未勾选只读范围：请先在连接中心勾选允许读取的文件夹（不做全库扫描）');
  }
  const dirs = validateReadFolders(vault, folders);
  const q = query.trim().toLowerCase();
  const items: KnowledgeSearchItem[] = [];
  for (const dir of dirs) {
    for (const file of walkMarkdown(dir, 2000)) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const { data, body } = parseFrontmatter(text);
      const title = String(data.title || path.basename(file, '.md'));
      if (q && !title.toLowerCase().includes(q) && !body.toLowerCase().includes(q)) continue;
      const rel = path.relative(vault, file).split(path.sep).join('/');
      let updated: string | null = null;
      try { updated = fs.statSync(file).mtime.toISOString(); } catch { /* 忽略 */ }
      items.push({
        external_id: rel, title,
        excerpt: excerptOf(body, query),
        source_url: data.source_url ? String(data.source_url) : null,
        updated_at: updated, provider: 'obsidian',
      });
      if (items.length >= limit) return items;
    }
  }
  return items;
}

export interface ObsidianNote {
  external_id: string; title: string; content_markdown: string;
  author: string; source_url: string; published_at: string; tags: string[];
}
/** 导入单篇：external_id 必须是勾选范围内的相对路径，范围外拒绝 */
export function obsidianReadNote(
  config: { vault_path: string; read_folders: string[] },
  externalId: string,
): ObsidianNote {
  const vault = validateVaultPath(config.vault_path);
  const folders = (config.read_folders ?? []).filter(Boolean);
  if (!folders.length) throw new KnowledgeError(400, 'Obsidian 尚未勾选只读范围，拒绝读取');
  const dirs = validateReadFolders(vault, folders);
  const abs = resolveInsideVault(vault, externalId, '笔记路径');
  if (!/\.md$/i.test(abs)) throw new KnowledgeError(400, 'Obsidian 导入仅支持 Markdown 笔记（.md）');
  if (!dirs.some((d) => abs === d || abs.startsWith(d + path.sep))) {
    throw new KnowledgeError(403, '该笔记不在已勾选的只读范围内，拒绝读取');
  }
  let text: string;
  try { text = fs.readFileSync(abs, 'utf8'); } catch { throw new KnowledgeError(404, `Obsidian 笔记不存在：${externalId}`); }
  const { data, body } = parseFrontmatter(text);
  return {
    external_id: path.relative(vault, abs).split(path.sep).join('/'),
    title: String(data.title || path.basename(abs, '.md')),
    content_markdown: body.trim(),
    author: String(data.author ?? ''),
    source_url: String(data.source_url ?? ''),
    published_at: String(data.published_at ?? ''),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
  };
}

export function sanitizeFileName(title: string): string {
  const name = String(title ?? '').replace(/[\\/:*?"<>|#^\[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return name || '未命名';
}

export interface ObsidianExportResult {
  path: string; external_id: string; conflict: boolean; updated: boolean;
  content_hash: string; attachments_saved: number; attachments_failed: string[];
  message: string;
}

/**
 * 导出到 vault 专用文件夹（默认 元弈梦媒/，可配但必须在 vault 内）。
 * 幂等靠 frontmatter metadream_id 找已有文件更新；保留「## 我的笔记」以下手写段；
 * 文件被手改（与上次回执 hash 不同且与新内容不同）另存冲突副本并明示，绝不静默覆盖。
 * 附件：正文图片落 附件/（本地 vault 内文件复制 / 外链与 /api/images 经回调下载），
 * 失败保留原链并在结果里明示。
 */
export async function obsidianExport(opts: {
  vault_path: string;
  export_folder: string;
  meta: ObsidianExportMeta;
  content_markdown: string;
  previous_hash?: string | null;
  fetch_image?: (url: string) => Promise<Buffer | null>;
  file_name?: string;
  conflict_strategy?: 'copy' | 'skip' | 'overwrite';
}): Promise<ObsidianExportResult> {
  const vault = validateVaultPath(opts.vault_path);
  const exportDir = resolveInsideVault(vault, opts.export_folder || '元弈梦媒', '导出文件夹');
  fs.mkdirSync(exportDir, { recursive: true });

  // 附件处理：先把图片落 附件/ 并改写相对链接
  let content = String(opts.content_markdown ?? '');
  let attachmentsSaved = 0;
  const attachmentsFailed: string[] = [];
  const imageRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const matches = [...content.matchAll(imageRe)];
  for (const m of matches) {
    const [whole, alt, url] = m;
    if (/^(data:|#)/.test(url) || url.startsWith('附件/') || url.startsWith('./附件/')) continue;
    try {
      let buf: Buffer | null = null;
      let ext = (url.split('?')[0].match(/\.(png|jpe?g|gif|webp|svg)$/i)?.[1] ?? 'png').toLowerCase();
      if (/^https?:\/\//i.test(url) || url.startsWith('/api/images/')) {
        buf = opts.fetch_image ? await opts.fetch_image(url) : null;
      } else {
        // 本地相对路径：只复制 vault 内的文件，不读 vault 外任意路径
        const local = resolveInsideVault(vault, decodeURIComponent(url), '附件路径');
        if (fs.existsSync(local) && fs.statSync(local).isFile()) buf = fs.readFileSync(local);
      }
      if (!buf?.length) throw new Error('empty');
      const name = `${sha256(buf.toString('base64')).slice(0, 16)}.${ext === 'jpeg' ? 'jpg' : ext}`;
      const attachDir = path.join(exportDir, '附件');
      fs.mkdirSync(attachDir, { recursive: true });
      const target = path.join(attachDir, name);
      if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
      content = content.replace(whole, `![${alt}](附件/${name})`);
      attachmentsSaved += 1;
    } catch {
      attachmentsFailed.push(url);
    }
  }

  const managedBody = `# ${opts.meta.title}\n\n${content.trim()}\n`;
  const contentHash = sha256(managedBody);

  // 按 metadream_id 找已有导出文件（只在导出文件夹内找）
  let existing: string | null = null;
  for (const file of walkMarkdown(exportDir, 2000)) {
    try {
      const { data } = parseFrontmatter(fs.readFileSync(file, 'utf8'));
      if (String(data.metadream_id ?? '') === opts.meta.metadream_id) { existing = file; break; }
    } catch { /* 读不了跳过 */ }
  }

  const compose = (handwritten: string) =>
    buildFrontmatter(opts.meta) + managedBody + '\n' +
    (handwritten.trim() ? handwritten.replace(/\s+$/, '') + '\n' : `${HANDWRITTEN_HEADING}\n`);

  if (existing) {
    const current = fs.readFileSync(existing, 'utf8');
    const { body } = parseFrontmatter(current);
    const { managed, handwritten } = splitHandwritten(body);
    const currentHash = sha256(managed.trim() ? managed.replace(/\s+$/, '') + '\n' : managed);
    const normalizedNew = sha256(managedBody);
    if (currentHash === normalizedNew) {
      return {
        path: existing, external_id: path.relative(vault, existing).split(path.sep).join('/'),
        conflict: false, updated: false, content_hash: contentHash,
        attachments_saved: attachmentsSaved, attachments_failed: attachmentsFailed,
        message: '内容未变化，已有文件保持不变（幂等）',
      };
    }
    const handModified = opts.previous_hash
      ? currentHash !== opts.previous_hash
      : true; // 无回执 hash 又内容不同：保守按冲突处理，不静默覆盖
    if (handModified && opts.conflict_strategy === 'skip') {
      return {
        path: existing, external_id: path.relative(vault, existing).split(path.sep).join('/'),
        conflict: true, updated: false, content_hash: contentHash,
        attachments_saved: attachmentsSaved, attachments_failed: attachmentsFailed,
        message: 'skipped_conflict：原文件已被手动修改，按规则跳过，保留用户版',
      };
    }
    if (handModified && opts.conflict_strategy === 'overwrite') {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      fs.writeFileSync(path.join(exportDir, `${sanitizeFileName(opts.meta.title)}-覆盖前备份-${stamp}.md`), current, 'utf8');
      fs.writeFileSync(existing, compose(handwritten), 'utf8');
      return {
        path: existing, external_id: path.relative(vault, existing).split(path.sep).join('/'),
        conflict: true, updated: true, content_hash: contentHash,
        attachments_saved: attachmentsSaved, attachments_failed: attachmentsFailed,
        message: '按规则覆盖（覆盖前已备份旧版），手写段已保留',
      };
    }
    if (handModified) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const conflictPath = path.join(
        exportDir, `${sanitizeFileName(opts.meta.title)}-冲突副本-${stamp}.md`);
      fs.writeFileSync(conflictPath, compose(handwritten), 'utf8');
      return {
        path: conflictPath, external_id: path.relative(vault, conflictPath).split(path.sep).join('/'),
        conflict: true, updated: true, content_hash: contentHash,
        attachments_saved: attachmentsSaved, attachments_failed: attachmentsFailed,
        message: '原文件已被手动修改，未覆盖；新内容已另存为冲突副本，请人工合并',
      };
    }
    fs.writeFileSync(existing, compose(handwritten), 'utf8');
    return {
      path: existing, external_id: path.relative(vault, existing).split(path.sep).join('/'),
      conflict: false, updated: true, content_hash: contentHash,
      attachments_saved: attachmentsSaved, attachments_failed: attachmentsFailed,
      message: '已更新已有导出文件，手写段已保留',
    };
  }

  // 新文件：同名文件已存在但不是我们导出的（无 metadream_id）→ 不覆盖，另存冲突副本
  let target = path.join(exportDir, `${sanitizeFileName(opts.file_name || opts.meta.title)}.md`);
  let conflict = false;
  if (fs.existsSync(target)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    target = path.join(exportDir, `${sanitizeFileName(opts.meta.title)}-冲突副本-${stamp}.md`);
    conflict = true;
  }
  fs.writeFileSync(target, compose(''), 'utf8');
  return {
    path: target, external_id: path.relative(vault, target).split(path.sep).join('/'),
    conflict, updated: true, content_hash: contentHash,
    attachments_saved: attachmentsSaved, attachments_failed: attachmentsFailed,
    message: conflict ? '导出文件夹已有同名文件（非梦媒导出），未覆盖，已另存冲突副本' : '已写入 Obsidian',
  };
}

/* ------------------------------------------------------------------ */
/* 飞书：固定 argv 调 lark-cli（execFile 无 shell、子命令白名单写死）。  */
/* 身份 --as user（用户自己），token 留在 CLI 密钥链，不经后端存储。     */
/* 命令树 2026-12-30 以 lark-cli 1.0.101 --help 只读核实。              */
/* ------------------------------------------------------------------ */

export const LARK_COMMANDS = {
  create_doc: ['docs', '+create'],
  search_docs: ['docs', '+search'],
  fetch_doc: ['docs', '+fetch'],
  search_minutes: ['minutes', '+search'],
  minute_detail: ['minutes', '+detail'],
} as const;

const TOKEN_RE = /^[A-Za-z0-9_-]{1,200}$/;
export function validateFeishuToken(v: string, what = '飞书 token'): string {
  const t = String(v ?? '').trim();
  if (!TOKEN_RE.test(t)) throw new KnowledgeError(400, `${what} 格式不合法`);
  return t;
}
/** external_id 可为 doc token / minute:<token> / 飞书文档 URL */
export function parseFeishuExternalId(externalId: string): { kind: 'doc' | 'minute'; token: string } {
  const raw = String(externalId ?? '').trim();
  if (raw.startsWith('minute:')) return { kind: 'minute', token: validateFeishuToken(raw.slice(7), '妙记 token') };
  if (raw.startsWith('doc:')) return { kind: 'doc', token: validateFeishuToken(raw.slice(4), '文档 token') };
  const urlMatch = raw.match(/^https:\/\/[a-z0-9.-]+\.(feishu\.cn|larksuite\.com)\/(docx|docs|wiki|minutes)\/([A-Za-z0-9_-]+)/i);
  if (urlMatch) {
    return urlMatch[2] === 'minutes'
      ? { kind: 'minute', token: urlMatch[3] }
      : { kind: 'doc', token: urlMatch[3] };
  }
  return { kind: 'doc', token: validateFeishuToken(raw, '文档 token') };
}

export function larkCreateDocArgv(opts: { title: string; target_folder_token?: string }): string[] {
  const argv = [...LARK_COMMANDS.create_doc, '--as', 'user',
    '--title', String(opts.title).slice(0, 200),
    '--doc-format', 'markdown', '--content', '-'];
  if (opts.target_folder_token) {
    argv.push('--parent-token', validateFeishuToken(opts.target_folder_token, '目标文件夹 token'));
  }
  return argv;
}
export function larkSearchDocsArgv(query: string, limit: number): string[] {
  return [...LARK_COMMANDS.search_docs, '--as', 'user', '--query', query.slice(0, 200),
    '--page-size', String(Math.min(20, Math.max(1, limit))), '--format', 'json'];
}
export function larkSearchMinutesArgv(query: string, limit: number): string[] {
  return [...LARK_COMMANDS.search_minutes, '--as', 'user', '--query', query.slice(0, 200),
    '--page-size', String(Math.min(30, Math.max(1, limit))), '--format', 'json'];
}
export function larkFetchDocArgv(token: string): string[] {
  return [...LARK_COMMANDS.fetch_doc, '--as', 'user', '--doc', validateFeishuToken(token),
    '--doc-format', 'markdown'];
}
export function larkMinuteDetailArgv(token: string): string[] {
  return [...LARK_COMMANDS.minute_detail, '--as', 'user',
    '--minute-tokens', validateFeishuToken(token, '妙记 token'),
    '--summary', '--todo', '--chapter', '--format', 'json'];
}

/** lark-cli 默认 JSON 信封：{ok, data} 或直接数据；错误走 stderr + 非零退出码 */
export function parseLarkJson(stdout: string): any {
  const text = String(stdout ?? '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
      if (!parsed.ok) {
        throw new KnowledgeError(502, `飞书 CLI 返回失败：${String(parsed.error ?? parsed.msg ?? '未知错误').slice(0, 300)}`);
      }
      return parsed.data ?? parsed;
    }
    return parsed;
  } catch (e) {
    if (e instanceof KnowledgeError) throw e;
    return null;
  }
}

function collectObjects(node: any, out: any[] = [], depth = 0): any[] {
  if (!node || depth > 8) return out;
  if (Array.isArray(node)) { for (const x of node) collectObjects(x, out, depth + 1); return out; }
  if (typeof node === 'object') {
    out.push(node);
    for (const v of Object.values(node)) collectObjects(v, out, depth + 1);
  }
  return out;
}
const pickStr = (obj: any, keys: string[]) => {
  for (const k of keys) if (typeof obj?.[k] === 'string' && obj[k].trim()) return obj[k].trim();
  return '';
};

export function parseFeishuSearchItems(data: any, kind: 'doc' | 'minute', limit: number): KnowledgeSearchItem[] {
  const stripHl = (v: string) => v.replace(/<\/?h>/gi, '').replace(/<[^>]+>/g, '').trim();
  const items: KnowledgeSearchItem[] = [];
  const seen = new Set<string>();
  // 真实形状（lark-cli 1.0.101 实测）：data.results[]，标题在 title_highlighted，
  // token/url/update_time 在 result_meta 内；妙记形状未实测，走通用递归兜底。
  const rows: any[] = Array.isArray(data?.results) ? data.results : collectObjects(data);
  for (const obj of rows) {
    const meta = obj?.result_meta && typeof obj.result_meta === 'object' ? obj.result_meta : obj;
    const token = pickStr(meta, kind === 'minute'
      ? ['minute_token', 'token', 'id']
      : ['doc_token', 'document_id', 'doc_id', 'token', 'obj_token', 'id'])
      || pickStr(obj, ['minute_token', 'doc_token', 'token', 'id']);
    const title = stripHl(pickStr(obj, ['title', 'name', 'doc_title', 'title_highlighted']));
    if (!token || !title || !TOKEN_RE.test(token) || seen.has(token)) continue;
    seen.add(token);
    const url = pickStr(meta, ['url', 'doc_url', 'link']) || pickStr(obj, ['url', 'doc_url', 'link']);
    const updatedRaw = meta.update_time ?? meta.updated_at ?? obj.update_time ?? obj.create_time;
    items.push({
      external_id: kind === 'minute' ? `minute:${token}` : token,
      title,
      excerpt: excerptOf(stripHl(pickStr(obj, ['summary', 'excerpt', 'snippet', 'description', 'summary_highlighted'])), ''),
      source_url: url || null,
      updated_at: typeof updatedRaw === 'number'
        ? new Date(updatedRaw > 1e12 ? updatedRaw : updatedRaw * 1000).toISOString()
        : (typeof updatedRaw === 'string' && updatedRaw ? updatedRaw : null),
      provider: 'feishu',
    });
    if (items.length >= limit) break;
  }
  return items;
}

export function parseFeishuCreatedDoc(data: any): { external_id: string; url: string | null } {
  for (const obj of collectObjects(data)) {
    const token = pickStr(obj, ['document_id', 'doc_id', 'doc_token', 'token']);
    const url = pickStr(obj, ['url', 'doc_url', 'link']);
    if (token || url) return { external_id: token || url, url: url || null };
  }
  throw new KnowledgeError(502, '飞书文档已创建但 CLI 未返回文档 id/链接，无法确认回执');
}

export function parseFeishuDocContent(data: any, fallbackTitle: string): { title: string; content_markdown: string } {
  if (typeof data === 'string' && data.trim()) return { title: fallbackTitle, content_markdown: data.trim() };
  let title = fallbackTitle;
  let content = '';
  for (const obj of collectObjects(data)) {
    if (!title || title === fallbackTitle) title = pickStr(obj, ['title', 'doc_title']) || title;
    const c = pickStr(obj, ['content', 'markdown', 'text', 'body']);
    if (c.length > content.length) content = c;
  }
  if (!content) throw new KnowledgeError(502, '飞书文档正文为空或 CLI 未返回正文，未导入');
  // docs +fetch 不回标题字段：从正文首个一级标题取
  if (title === fallbackTitle) {
    const heading = content.match(/^#\s+(.+)$/m);
    if (heading) title = heading[1].trim().slice(0, 200);
  }
  return { title, content_markdown: content };
}

export function parseFeishuMinuteContent(data: any): { title: string; content_markdown: string } {
  const parts: string[] = [];
  let title = '飞书妙记';
  for (const obj of collectObjects(data)) {
    title = pickStr(obj, ['title', 'topic', 'name']) || title;
    for (const k of ['summary', 'ai_summary', 'todo', 'todos', 'chapter', 'chapters', 'transcript', 'content']) {
      const v = obj?.[k];
      if (typeof v === 'string' && v.trim() && !parts.includes(v.trim())) parts.push(v.trim());
      else if (Array.isArray(v)) {
        const lines = v.map((x: any) => typeof x === 'string' ? x : pickStr(x, ['content', 'text', 'title', 'summary'])).filter(Boolean);
        if (lines.length) parts.push(lines.map((l) => `- ${l}`).join('\n'));
      }
    }
  }
  if (!parts.length) throw new KnowledgeError(502, '飞书妙记未返回纪要/待办/章节内容，未导入（逐字稿需在飞书内查看）');
  return { title, content_markdown: parts.join('\n\n') };
}

/** 固定探测路径（配置未填 lark_cli_path 时）：PATH 上的 lark-cli 优先靠 execFile 解析 */
export function larkCliCandidates(homeDir: string = os.homedir()): string[] {
  return [
    '/opt/homebrew/bin/lark-cli',
    '/usr/local/bin/lark-cli',
    path.join(homeDir, '.local', 'bin', 'lark-cli'),
    path.join(homeDir, '.npm-global', 'bin', 'lark-cli'),
    path.join(homeDir, 'Library', 'pnpm', 'lark-cli'),
  ];
}
export function resolveLarkCliPath(configured: string): string | null {
  const c = String(configured ?? '').trim();
  if (c) {
    if (!path.isAbsolute(c)) throw new KnowledgeError(400, 'lark_cli_path 必须是绝对路径');
    if (!path.basename(c).startsWith('lark-cli')) throw new KnowledgeError(400, 'lark_cli_path 必须指向 lark-cli 可执行文件');
    return fs.existsSync(c) ? c : null;
  }
  for (const candidate of larkCliCandidates()) if (fs.existsSync(candidate)) return candidate;
  return null;
}

/* ------------------------------------------------------------------ */
/* ima：后端中转 OpenAPI。凭证只发往 ima.qq.com，日志不落凭证。          */
/* 端点（2026-12-30 公开资料核实）：note 组 /openapi/note/v1/*，        */
/* wiki 组 /openapi/wiki/v1/*，头 ima-openapi-clientid/apikey。         */
/* ------------------------------------------------------------------ */

export const IMA_BASE_URL = 'https://ima.qq.com';
export type FetchLike = (url: string, init: any) => Promise<any>;

export class ImaClient {
  private readonly clientId: string;
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly baseUrl: string;
  constructor(
    clientId: string,
    apiKey: string,
    fetchFn: FetchLike = (globalThis as any).fetch,
    baseUrl: string = IMA_BASE_URL,
  ) {
    this.clientId = clientId;
    this.apiKey = apiKey;
    this.fetchFn = fetchFn;
    this.baseUrl = baseUrl;
  }

  async call(endpoint: string, body: Record<string, any>): Promise<any> {
    if (!this.clientId || !this.apiKey) {
      throw new KnowledgeError(400, 'ima 未配置凭证：请先在连接中心填写 Client ID 与 API Key（ima.qq.com/agent-interface 生成）');
    }
    if (!endpoint.startsWith('/openapi/')) throw new KnowledgeError(500, 'ima 端点不合法');
    let res: any;
    try {
      res = await this.fetchFn(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'ima-openapi-clientid': this.clientId,
          'ima-openapi-apikey': this.apiKey,
        },
        body: JSON.stringify(body ?? {}),
        signal: typeof AbortSignal !== 'undefined' && (AbortSignal as any).timeout
          ? (AbortSignal as any).timeout(30_000) : undefined,
      });
    } catch (e: any) {
      throw new KnowledgeError(502, `ima 接口请求失败（网络）：${String(e?.message ?? e).slice(0, 200)}`);
    }
    let payload: any = null;
    try { payload = await res.json(); } catch { /* 非 JSON */ }
    const code = Number(payload?.code ?? payload?.ret ?? (res.ok ? 0 : res.status));
    if (!res.ok || (code !== 0 && !Number.isNaN(code))) {
      const msg = String(payload?.msg ?? payload?.message ?? '').slice(0, 200);
      if (code === 20002) throw new KnowledgeError(429, 'ima 接口限流（错误码 20002）：请稍后再试');
      if (code === 110037 || res.status === 401 || res.status === 403) {
        throw new KnowledgeError(401, `ima 凭证已失效或无权限（错误码 ${code}）：请到 ima.qq.com/agent-interface 重新生成并在连接中心更新`);
      }
      throw new KnowledgeError(502, `ima 接口返回错误（错误码 ${code}）${msg ? `：${msg}` : ''}`);
    }
    return payload?.data ?? payload;
  }

  /** 搜索：配了目标知识库搜库内条目；否则搜笔记 */
  async search(query: string, limit: number, targetKnowledgeBaseId?: string): Promise<KnowledgeSearchItem[]> {
    if (targetKnowledgeBaseId) {
      const data = await this.call('/openapi/wiki/v1/search_knowledge', {
        query, knowledge_base_id: targetKnowledgeBaseId, cursor: '',
      });
      return parseImaWikiItems(data, limit);
    }
    const data = await this.call('/openapi/note/v1/search_note_book', {
      search_type: 0, query_info: { title: query }, start: 0, end: limit,
    });
    return parseImaNoteItems(data, limit);
  }

  async readNote(docId: string): Promise<{ title: string; content_markdown: string }> {
    const data = await this.call('/openapi/note/v1/get_doc_content', {
      doc_id: docId, target_content_format: 0,
    });
    const content = pickLongestString(data, ['content', 'text', 'doc_content', 'plain_text']);
    if (!content) throw new KnowledgeError(502, 'ima 笔记正文为空或接口未返回正文，未导入');
    return { title: pickLongestString(data, ['title']) || 'ima 笔记', content_markdown: content };
  }

  async readWikiMedia(mediaId: string): Promise<{ title: string; content_markdown: string; source_url: string }> {
    const data = await this.call('/openapi/wiki/v1/get_media_info', { media_id: mediaId });
    const title = pickLongestString(data, ['title', 'name']) || 'ima 知识条目';
    const url = pickLongestString(data, ['url', 'media_url', 'download_url', 'original_url']);
    let content = pickLongestString(data, ['content', 'text', 'summary']);
    if (!content && url) {
      // 原文链接兜底：只抓文本类内容，抓不到诚实报错不假装导入
      try {
        const res = await this.fetchFn(url, { method: 'GET' });
        const text = typeof res?.text === 'function' ? await res.text() : '';
        content = String(text ?? '').replace(/<script[\s\S]*?<\/script>/gi, '')
          .replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ').trim().slice(0, 100_000);
      } catch { /* 下面统一报错 */ }
    }
    if (!content) throw new KnowledgeError(502, 'ima 条目未返回正文且原文链接抓取失败，未导入');
    return { title, content_markdown: content, source_url: url };
  }

  /** 导出：先 import_doc 存笔记；配了目标库再 add_knowledge 关联入库 */
  async exportNote(title: string, contentMarkdown: string, targetKnowledgeBaseId?: string):
    Promise<{ external_id: string; url: string | null; path: string; message: string }> {
    const content = `# ${title}\n\n${String(contentMarkdown ?? '').trim()}`;
    const data = await this.call('/openapi/note/v1/import_doc', {
      content_format: 1, content,
    });
    const docId = pickLongestString(data, ['doc_id', 'docid', 'id']);
    if (!docId) throw new KnowledgeError(502, 'ima 笔记已创建但接口未返回 doc_id，无法确认回执');
    if (!targetKnowledgeBaseId) {
      return { external_id: `note:${docId}`, url: null, path: `ima 笔记/${docId}`, message: '已存为 ima 笔记' };
    }
    try {
      await this.call('/openapi/wiki/v1/add_knowledge', {
        media_type: 11,
        note_info: { content_id: docId },
        knowledge_base_id: targetKnowledgeBaseId,
      });
      return {
        external_id: `note:${docId}`, url: null,
        path: `ima 知识库/${targetKnowledgeBaseId}/${docId}`,
        message: '已存为 ima 笔记并关联进目标知识库',
      };
    } catch (e: any) {
      return {
        external_id: `note:${docId}`, url: null, path: `ima 笔记/${docId}`,
        message: `已存为 ima 笔记，但关联目标知识库失败：${String(e?.message ?? e).slice(0, 200)}`,
      };
    }
  }
}

function pickLongestString(node: any, keys: string[]): string {
  let best = '';
  for (const obj of collectObjects(node)) {
    const v = pickStr(obj, keys);
    if (v.length > best.length) best = v;
  }
  return best;
}

export function parseImaNoteItems(data: any, limit: number): KnowledgeSearchItem[] {
  const items: KnowledgeSearchItem[] = [];
  const seen = new Set<string>();
  for (const obj of collectObjects(data)) {
    const docId = pickStr(obj, ['docid', 'doc_id']);
    const title = pickStr(obj, ['title']);
    if (!docId || !title || seen.has(docId)) continue;
    seen.add(docId);
    const modify = Number(obj.modify_time ?? obj.create_time ?? 0);
    items.push({
      external_id: `note:${docId}`, title,
      excerpt: excerptOf(pickStr(obj, ['summary', 'excerpt']).replace(/<[^>]+>/g, ''), ''),
      source_url: null,
      updated_at: modify ? new Date(modify > 1e12 ? modify : modify * 1000).toISOString() : null,
      provider: 'ima',
    });
    if (items.length >= limit) break;
  }
  return items;
}

export function parseImaWikiItems(data: any, limit: number): KnowledgeSearchItem[] {
  const items: KnowledgeSearchItem[] = [];
  const seen = new Set<string>();
  for (const obj of collectObjects(data)) {
    const mediaId = pickStr(obj, ['media_id', 'id']);
    const title = pickStr(obj, ['title', 'name']);
    if (!mediaId || !title || seen.has(mediaId)) continue;
    seen.add(mediaId);
    items.push({
      external_id: `wiki:${mediaId}`, title,
      excerpt: excerptOf(pickStr(obj, ['highlight_content', 'summary', 'excerpt']).replace(/<[^>]+>/g, ''), ''),
      source_url: pickStr(obj, ['url', 'original_url']) || null,
      updated_at: null, provider: 'ima',
    });
    if (items.length >= limit) break;
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* P1 索引枚举：只枚举勾选范围内的笔记元数据+正文（正文仅供上层算   */
/* 哈希/词项/向量，索引不存原文）。无勾选返回空，绝不全库扫描。     */
/* ------------------------------------------------------------------ */
export interface ObsidianIndexNote {
  external_id: string; title: string; content_markdown: string;
  source_url: string | null; updated_at: string | null;
}
export function obsidianListNotes(
  config: { vault_path: string; read_folders: string[] },
  cap = 2000,
): ObsidianIndexNote[] {
  const folders = (config.read_folders ?? []).filter(Boolean);
  if (!folders.length) return [];
  const vault = validateVaultPath(config.vault_path);
  const dirs = validateReadFolders(vault, folders);
  const out: ObsidianIndexNote[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const file of walkMarkdown(dir, cap)) {
      const rel = path.relative(vault, file).split(path.sep).join('/');
      if (seen.has(rel)) continue;
      seen.add(rel);
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const { data, body } = parseFrontmatter(text);
      let updated: string | null = null;
      try { updated = fs.statSync(file).mtime.toISOString(); } catch { /* 忽略 */ }
      out.push({
        external_id: rel,
        title: String(data.title || path.basename(file, '.md')),
        content_markdown: body.trim(),
        source_url: data.source_url ? String(data.source_url) : null,
        updated_at: updated,
      });
      if (out.length >= cap) return out;
    }
  }
  return out;
}
