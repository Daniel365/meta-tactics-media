import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { runtimeConfigString } from '../config-center/runtime-config';
import {
  GithubRepoItem,
  GithubSearchResult,
  InstallGithubResult,
  MarketSkill,
  Skill,
  SkillContextItem,
  SkillMount,
  SkillSource,
  SkillSurface,
  isSkillSurface,
} from './skill.entity';
import { InstallGithubDto, InstallSkillDto } from './dto/skill.dto';

const ALLOWED_HOSTS = new Set(['github.com', 'raw.githubusercontent.com']);
const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[::1\])/i;

/** 只接受 github.com / raw.githubusercontent.com，拒绝私网/回环/文件协议，防 SSRF。 */
export function assertAllowedUrl(input: string): void {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new BadRequestException('非法的来源 URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BadRequestException('仅允许 http/https 来源');
  }
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST_RE.test(host) || !ALLOWED_HOSTS.has(host)) {
    throw new BadRequestException(`来源域名不在白名单：${host}`);
  }
}

export interface ParsedGithubRepo { owner: string; repo: string; ref?: string; subdir?: string }

/**
 * 解析用户粘贴的 GitHub 来源：owner/repo、完整仓库链接、.git、SSH，
 * 以及 /tree/<ref>/<subdir>、/blob/<ref>/<path>/SKILL.md 深链接。
 * 只认 github.com，解析失败返回 null（调用方给人话报错）。
 */
export function parseGithubRepo(input: string): ParsedGithubRepo | null {
  let s = (input ?? '').trim();
  if (!s) return null;
  // git@github.com:owner/repo.git / ssh://git@github.com/owner/repo.git
  const ssh = s.match(/^(?:ssh:\/\/)?git@github\.com[:\/](.+)$/i);
  if (ssh) s = `https://github.com/${ssh[1]}`;
  else if (/^(?:www\.)?github\.com\//i.test(s)) s = `https://${s.replace(/^www\./i, '')}`;

  let parts: string[];
  if (/^https?:\/\//i.test(s)) {
    let url: URL;
    try { url = new URL(s); } catch { return null; }
    if (!/^(?:www\.)?github\.com$/i.test(url.hostname)) return null;
    parts = url.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  } else {
    parts = s.split('/').filter(Boolean);
  }
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  const out: ParsedGithubRepo = { owner, repo };
  const rest = parts.slice(2);
  if (rest.length) {
    if ((rest[0] === 'tree' || rest[0] === 'blob') && rest[1]) {
      out.ref = rest[1];
      let sub = rest.slice(2);
      if (sub.length && /^SKILL\.md$/i.test(sub[sub.length - 1])) sub = sub.slice(0, -1);
      if (sub.length) out.subdir = sub.join('/');
    } else if (rest.length === 1 && /^SKILL\.md$/i.test(rest[0])) {
      // 仓库根 SKILL.md 深链接，无子目录
    } else {
      return null;
    }
  }
  if (out.subdir && (out.subdir.includes('..') || out.subdir.startsWith('/'))) return null;
  return out;
}

const now = () => new Date().toISOString();
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const fullSha = (s: string) => createHash('sha256').update(s).digest('hex');

/** GitHub 匿名搜索的超时；超时当成失败返回空列表，不向上抛。 */
const GITHUB_TIMEOUT_MS = 8000;
/** 搜索缓存 60 秒，避免前端防抖 + 翻页把匿名限额打满（未认证 10 req/min）。 */
const SEARCH_CACHE_TTL_MS = 60_000;
/** SKILL.md 体积上限 512KB，只接受文本。 */
const MAX_MANIFEST_BYTES = 512 * 1024;

const GITHUB_API = 'https://api.github.com/search/repositories';
const RAW_BASE = 'https://raw.githubusercontent.com';

/** 内置示例技能：开箱即可在「已安装」看到，并默认挂到对应环节。 */
const BUILTIN: Array<{ id: string; name: string; description: string; surfaces: SkillSurface[]; body: string }> = [
  {
    id: 'builtin-script-polish',
    name: '口播稿润色',
    description: '把口播稿按短视频节奏润色，突出结论与钩子；触发词：润色、口播、脚本。',
    surfaces: ['writing', 'global'],
    body: `# 口播稿润色

## 何时用
用户要把一段文字改成「能直接对着镜头念」的口播稿时。

## 硬性要求
1. 开头 3 秒必须给出信息增量：反常识判断、具体数字、或一个让人想听下去的问题。禁止「大家好」「今天想聊聊」这类暖场。
2. 每句话不超过 25 个字。超过就断句，不要用逗号硬连。
3. 一段只讲一件事。出现「另外」「顺便」就把那半句拆成新段落。
4. 结论前置：先说判断，再说理由。观众随时可能划走，把最重要的放在最前面。
5. 口语优先：把书面连接词（因此、综上、基于此）换成口语（所以说、你看、结果就是）。
6. 删掉所有不承载信息的修饰：非常、十分、极其、可以说、某种程度上。
7. 结尾给一个可执行动作或一个开放问题，不要用「希望对你有帮助」。

## 禁止
- 不使用「第一、第二、第三」这种念出来很硬的编号，改成自然过渡。
- 不堆形容词，一个观点配一个具体例子。
- 不写无法验证的绝对化表述（最好、第一、保证、100%）。`,
  },
  {
    id: 'builtin-source-digest',
    name: '素材摘要提炼',
    description: '把采集到的长素材压成三句话摘要与可复用观点；触发词：摘要、提炼、素材。',
    surfaces: ['sources'],
    body: `# 素材摘要提炼

## 输出结构
1. 一句话结论：这条素材最值得拿走的判断。
2. 三条支撑事实：原文里能直接引用的数字、案例或原话。
3. 可复用观点：能迁移到其它选题的抽象结论（去掉具体人名品牌）。
4. 可用切口：三个能直接当口播开头的角度。

## 规则
- 只用原文出现过的信息，不补充外部知识，不推测作者意图。
- 数字必须原样保留，不改写不四舍五入。
- 原文没有的观点标注「（原文未展开）」，不要替它编。
- 摘要总长不超过原文的 15%。`,
  },
  {
    id: 'builtin-cover-title',
    name: '封面标题生成',
    description: '按反常识/数字钩子生成封面标题候选；触发词：标题、封面、钩子。',
    surfaces: ['production', 'cover'],
    body: `# 封面标题生成

## 生成规则
一次给 6 条候选，覆盖四种钩子：
1. 反常识：先给一个和直觉相反的判断（「越努力越没流量」）。
2. 具体数字：标题里带一个真实数字（「3 个月 0 到 8 万粉」）。
3. 身份指向：明确说给谁看（「给做知识口播的人」）。
4. 代价/损失：说清不看会失去什么。

## 硬约束
- 每条不超过 16 个字，超过在封面会被截断。
- 不用问号开头（问句在信息流里点击率低于陈述句）。
- 不出现绝对化用语：最、第一、唯一、保证、100%。
- 不用「震惊」「必看」「速看」这类已被平台判为标题党的词。
- 数字必须能在正文里找到出处，找不到就不用。`,
  },
];

/**
 * 精选目录（人工维护，不联网）：市场页「精选」区展示。
 * 这里只做策展提示，真实排序与最新数据请走 GET /skills/github/search。
 */
const MARKET: MarketSkill[] = [
  {
    owner: 'anthropics',
    repo: 'skills',
    description: 'Anthropic 官方 Agent Skills 规范与示例，含文档处理、写作与数据分析 skill。',
    stars: 58000,
    tags: ['官方', 'SKILL.md', '规范'],
    curated: true,
  },
  {
    owner: 'vercel-labs',
    repo: 'skills',
    description: 'skills.sh 命令行与 skills-lock 管理，支持 owner/repo、tag pin、子目录安装。',
    stars: 12000,
    tags: ['CLI', '版本锁', 'GitHub'],
    curated: true,
  },
  {
    owner: 'openai',
    repo: 'codex',
    description: 'Codex CLI 的 skills 约定与本机 agent 接入示例，适合本地执行通道。',
    stars: 52000,
    tags: ['Codex', '本地 Agent'],
    curated: true,
  },
  {
    owner: 'sst',
    repo: 'opencode',
    description: 'OpenCode 的 Skills 运行时：HTTP catalog、多源发现与渐进披露权限控制。',
    stars: 31000,
    tags: ['OpenCode', 'Catalog'],
    curated: true,
  },
  {
    owner: 'langgenius',
    repo: 'dify',
    description: 'Dify 插件/Skill 市场与 manifest.yaml 规范，含 GitHub Release 分发实践。',
    stars: 41000,
    tags: ['Plugin', 'Manifest'],
    curated: true,
  },
  {
    owner: 'coze-dev',
    repo: 'coze-studio',
    description: 'Coze Studio 开源 Agent 平台，资源化挂载 Plugin / Workflow / Knowledge。',
    stars: 16000,
    tags: ['Agent', '资源挂载'],
    curated: true,
  },
  {
    owner: 'ltdrdata',
    repo: 'ComfyUI-Manager',
    description: 'ComfyUI 社区节点管理器，custom-node-list 索引与安装安全分级参考。',
    stars: 14000,
    tags: ['ComfyUI', '节点'],
    curated: true,
  },
  {
    owner: 'anthropics',
    repo: 'claude-code',
    description: 'Claude Code 官方 skills 与插件市场示例，SKILL.md 与子目录安装范式。',
    stars: 34000,
    tags: ['Claude', '官方'],
    curated: true,
  },
];

/** 模拟从 GitHub 目录拉到的 SKILL.md frontmatter（纯本地，不联网）。 */
function mockManifest(owner: string, repo: string, subdir?: string) {
  const key = [owner, repo, subdir].filter(Boolean).join('/');
  const label = subdir ? subdir.split('/').filter(Boolean).pop()! : repo;
  return {
    name: label.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'skill',
    description: `${label} 技能包（来自 ${owner}/${repo}${subdir ? `/${subdir}` : ''}）：按 SKILL.md 约定提供可渐进披露的指令与知识。`,
    sha256: sha(key),
  };
}

/** 解析 SKILL.md 的 YAML frontmatter（只取 name/description，不引依赖）。 */
export function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const text = raw.replace(/^\uFEFF/, '');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { body: text };
  const out: { name?: string; description?: string } = {};
  const lines = m[1].split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    if (key !== 'name' && key !== 'description') continue;

    let val = kv[2].trim();
    // YAML block scalar：description: | 或 > ，后续缩进行都属于该字段
    if (/^[|>][+-]?$/.test(val)) {
      const buf: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        if (next.trim() && !/^\s/.test(next)) break; // 回到同层，字段结束
        if (/^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(next)) break;
        buf.push(next.trim());
        j++;
      }
      i = j - 1;
      val = buf.filter(Boolean).join(' ');
    } else {
      val = val.replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '').trim();
    }
    if (val) out[key as 'name' | 'description'] = val;
  }
  return { ...out, body: (m[2] ?? '').trim() };
}

/** 按 description 关键词猜环节建议：返回一个或多个 surface。 */
export function suggestSurfaces(description: string, name = ''): SkillSurface[] {
  const t = `${name} ${description}`.toLowerCase();
  const hit: SkillSurface[] = [];
  const rules: Array<[SkillSurface, RegExp]> = [
    ['sources', /选题|热点|采集|素材|摘要|提炼|source|digest|trend|research/],
    ['writing', /润色|口播|文案|写稿|成稿|改写|脚本|writing|copy|script|polish/],
    ['production', /成片|分镜|配音|字幕|production|storyboard|voiceover/],
    ['cover', /封面|标题|配图|缩略图|cover|thumbnail|title/],
    ['repurpose', /一稿多吃|分发|多平台|切片|repurpose|reuse|cross-post/],
    ['publish', /发布|复盘|数据|运营|publish|analytics|review|retro/],
  ];
  for (const [surface, re] of rules) if (re.test(t)) hit.push(surface);
  return hit.length ? hit : ['global'];
}

@Injectable()
export class SkillService implements OnModuleInit {
  private readonly logger = new Logger(SkillService.name);
  /** 内存是读写缓存，SQLite 是真相源：进程重启后技能/挂载/启停都还在。 */
  private readonly skills = new Map<string, Skill>();
  private readonly mountStore = new Map<string, SkillMount>();
  /** SKILL.md 正文（渐进披露第二层）：只在用户显式选中该技能时才注入模型 */
  private readonly bodies = new Map<string, string>();
  /** 搜索缓存：key = query|sort|page，value = 结果 + 写入时间戳 */
  private readonly searchCache = new Map<string, { at: number; value: GithubSearchResult }>();

  constructor(private readonly db: StorageService) {}

  onModuleInit() {
    // 显示名列迁移：老库无 display_name 时补列（已存在则抛错忽略）
    try { this.db.run('ALTER TABLE skills ADD COLUMN display_name TEXT'); } catch { /* 已有列 */ }
    try { this.db.run('ALTER TABLE skills ADD COLUMN owner_workspace_id TEXT'); } catch { /* 已有列 */ }
    this.load();
    this.seed();
  }

  /** 从 SQLite 读回全部技能与挂载关系 */
  private load() {
    try {
      const rows = this.db.all<any>('SELECT * FROM skills');
      for (const r of rows) {
        this.skills.set(r.id, {
          id: r.id,
          name: r.name ?? '',
          displayName: r.display_name ?? undefined,
          ownerWorkspaceId: r.owner_workspace_id ?? undefined,
          description: r.description ?? '',
          source: (r.source ?? 'local') as SkillSource,
          owner: r.owner ?? undefined,
          repo: r.repo ?? undefined,
          ref: r.ref ?? undefined,
          subdir: r.subdir ?? undefined,
          enabled: !!r.enabled,
          mountedSurfaces: [],
          sha256: r.sha256 ?? undefined,
          installedAt: r.installed_at ?? now(),
          manifestPath: r.manifest_path ?? undefined,
          importedAt: r.imported_at ?? undefined,
          fileName: r.file_name ?? undefined,
          sizeBytes: r.size_bytes ?? undefined,
        });
        if (r.body) this.bodies.set(r.id, String(r.body));
      }
      const mounts = this.db.all<any>('SELECT * FROM skill_mounts');
      for (const m of mounts) {
        if (!isSkillSurface(m.surface)) continue;
        this.mountStore.set(`${m.skill_id}::${m.surface}`, {
          skillId: m.skill_id,
          surface: m.surface,
          enabled: !!m.enabled,
        });
        const s = this.skills.get(m.skill_id);
        if (s && m.enabled) s.mountedSurfaces.push(m.surface);
      }
      if (rows.length) this.logger.log(`技能已从库载入：${rows.length} 个技能 / ${mounts.length} 条挂载`);
    } catch (e) {
      this.logger.warn(`技能载入失败，退回内置：${(e as Error).message}`);
    }
  }

  /**
   * 内置技能只在库里没有时写入一次；用户后续的启停/卸载不会被重启覆盖。
   * 另有一种历史状态要自愈：skills 表已有行但 skill_mounts 全空
   * （旧版本只写内存、升级后第一次 load 会读到空挂载），此时按内置定义补一次挂载。
   */
  private seed() {
    const mountTableEmpty = this.mountStore.size === 0;
    for (const b of BUILTIN) {
      if (this.skills.has(b.id)) {
        // 旧版本只存摘要不存正文，内置技能要补回 body，否则「注入正文」是空转
        if (!this.bodies.get(b.id)?.trim()) {
          this.bodies.set(b.id, b.body);
          this.persist(this.skills.get(b.id)!);
        }
        if (mountTableEmpty && !this.skills.get(b.id)!.mountedSurfaces.length) {
          const cur = this.skills.get(b.id)!;
          cur.mountedSurfaces = [...b.surfaces];
          for (const surface of b.surfaces) {
            this.mountStore.set(`${b.id}::${surface}`, { skillId: b.id, surface, enabled: true });
            this.persistMount(b.id, surface, true);
          }
        }
        continue;
      }
      const skill: Skill = {
        id: b.id,
        name: b.name,
        description: b.description,
        source: 'builtin',
        enabled: true,
        mountedSurfaces: [...b.surfaces],
        installedAt: now(),
      };
      this.skills.set(skill.id, skill);
      this.bodies.set(skill.id, b.body);
      for (const surface of b.surfaces) {
        this.mountStore.set(`${skill.id}::${surface}`, { skillId: skill.id, surface, enabled: true });
        this.persistMount(skill.id, surface, true);
      }
      this.persist(skill);
    }
  }

  /** 写穿：任何技能字段变化都落库，避免只改内存 */
  private persist(s: Skill) {
    try {
      this.db.run(
        `INSERT INTO skills (id,name,display_name,owner_workspace_id,description,source,owner,repo,ref,subdir,enabled,sha256,installed_at,manifest_path,body,imported_at,file_name,size_bytes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, display_name=excluded.display_name, owner_workspace_id=excluded.owner_workspace_id, description=excluded.description, source=excluded.source,
           owner=excluded.owner, repo=excluded.repo, ref=excluded.ref, subdir=excluded.subdir,
           enabled=excluded.enabled, sha256=excluded.sha256, installed_at=excluded.installed_at,
           manifest_path=excluded.manifest_path,
           imported_at=excluded.imported_at, file_name=excluded.file_name, size_bytes=excluded.size_bytes,
           body=COALESCE(excluded.body, skills.body)`,
        s.id,
        s.name,
        s.displayName ?? null,
        s.ownerWorkspaceId ?? null,
        s.description,
        s.source,
        s.owner ?? null,
        s.repo ?? null,
        s.ref ?? null,
        s.subdir ?? null,
        s.enabled ? 1 : 0,
        s.sha256 ?? null,
        s.installedAt,
        s.manifestPath ?? null,
        this.bodies.get(s.id) ?? null,
        s.importedAt ?? null,
        s.fileName ?? null,
        s.sizeBytes ?? null,
      );
    } catch (e) {
      this.logger.warn(`技能落库失败 ${s.id}: ${(e as Error).message}`);
    }
  }

  private persistMount(skillId: string, surface: string, enabled: boolean) {
    try {
      if (enabled) {
        this.db.run(
          'INSERT INTO skill_mounts (skill_id,surface,enabled) VALUES (?,?,1) ON CONFLICT(skill_id,surface) DO UPDATE SET enabled=1',
          skillId,
          surface,
        );
      } else {
        this.db.run('DELETE FROM skill_mounts WHERE skill_id=? AND surface=?', skillId, surface);
      }
    } catch (e) {
      this.logger.warn(`挂载落库失败 ${skillId}::${surface}: ${(e as Error).message}`);
    }
  }

  /** 技能正文（SKILL.md body）：显式选中时注入模型；没有正文则退回 description */
  body(id: string): string {
    return this.bodies.get(id) ?? '';
  }

  /**
   * 生成「会拼进 system 的那段技能上下文」。格式放这里而不是 ai.service，
   * 是为了让 /skills/inject-preview 能原样复现模型实际收到的内容，不用复制一份逻辑。
   */
  private visible(s: Skill, workspaceId = ''): boolean {
    return !s.ownerWorkspaceId || (!!workspaceId && s.ownerWorkspaceId === workspaceId);
  }
  private withScope(s: Skill): Skill {
    return { ...s, scope: s.ownerWorkspaceId ? 'workspace' : 'platform' };
  }
  /** 写权限：ownerWs=undefined 管理端只动平台技能；ownerWs=工作台 id 用户只动本工作台技能 */
  private writable(s: Skill, ownerWs?: string): boolean {
    return ownerWs === undefined ? !s.ownerWorkspaceId : !!ownerWs && s.ownerWorkspaceId === ownerWs;
  }

  injectPreview(surface: string, picked: string[] = [], workspaceId = ''): string {
    const parts: string[] = [];
    const hits = this.context(isSkillSurface(surface) ? surface : 'global', workspaceId);
    if (hits.length) {
      parts.push(`[本环节可用技能，命中再读详情]\n${hits.map((s) => `- ${s.name}: ${s.description}`).join('\n')}`);
    }
    for (const s of this.selected(picked, workspaceId)) {
      const body = (s.body || '').trim();
      parts.push(
        body
          ? `[本次必须遵循的技能：${s.name}]\n${body.slice(0, 6000)}`
          : `[本次必须遵循的技能：${s.name}]\n${s.description}`,
      );
    }
    return parts.length ? `\n\n${parts.join('\n\n')}` : '';
  }

  /** 按 id 批量取正文，供 ai.service 注入显式选中的技能 */
  selected(ids: string[], workspaceId = ''): Array<{ id: string; name: string; body: string; description: string }> {
    const out: Array<{ id: string; name: string; body: string; description: string }> = [];
    for (const id of ids) {
      const s = this.skills.get(id);
      if (!s || !s.enabled || !this.visible(s, workspaceId)) continue;
      out.push({ id: s.id, name: s.displayName || s.name, body: this.body(s.id), description: s.description });
    }
    return out;
  }

  /** ?surface= 过滤：只返回已启用且挂在该环节（含 global）的技能。 */
  list(surface?: string, workspaceId = ''): Skill[] {
    const all = Array.from(this.skills.values())
      .filter((s) => this.visible(s, workspaceId))
      .map((s) => ({
        ...this.withScope(s),
        mountedSurfaces: [...s.mountedSurfaces],
        bodyLength: (this.bodies.get(s.id) ?? '').length,
      }));
    if (!isSkillSurface(surface)) return all;
    return all.filter(
      (s) => s.enabled && (s.mountedSurfaces.includes(surface) || s.mountedSurfaces.includes('global')),
    );
  }

  detail(id: string, workspaceId = ''): Skill | null {
    const s = this.skills.get(id);
    if (!s || !this.visible(s, workspaceId)) return null;
    return { ...this.withScope(s), mountedSurfaces: [...s.mountedSurfaces], body: this.bodies.get(s.id) ?? '' };
  }

  /** 管理端技能中心：只看平台内置，用户自加不进管理端 */
  adminList(): Skill[] {
    return this.list().filter((s) => !s.ownerWorkspaceId);
  }

  /** 用户在自己工作台新增技能（与音色/数字人同定位） */
  createWorkspaceSkill(workspaceId: string, input: { name: string; description?: string; body?: string; enabled?: boolean; surfaces?: string[] }): Skill {
    const name = String(input.name ?? '').trim().slice(0, 80);
    if (!name) throw new BadRequestException('技能名称不能为空');
    const id = `ws-${sha(`${workspaceId}:${name}:${Date.now()}:${Math.random()}`)}`;
    const surfaces = (input.surfaces ?? ['writing']).filter(isSkillSurface);
    const skill: Skill = {
      id,
      name,
      description: String(input.description ?? '').trim().slice(0, 1000),
      source: 'local',
      ownerWorkspaceId: workspaceId,
      enabled: input.enabled !== false,
      mountedSurfaces: [...surfaces],
      installedAt: now(),
    };
    this.skills.set(id, skill);
    this.bodies.set(id, String(input.body ?? '').slice(0, 524288));
    for (const surface of surfaces) {
      this.mountStore.set(`${id}::${surface}`, { skillId: id, surface, enabled: true });
      this.persistMount(id, surface, true);
    }
    this.persist(skill);
    return { ...this.withScope(skill), mountedSurfaces: [...surfaces], body: this.bodies.get(id) ?? '' };
  }

  /** 人工精选目录（curated 标记），与 GitHub 实时搜索区分。 */
  market(): MarketSkill[] {
    return MARKET.map((m) => ({ ...m, tags: [...m.tags] }));
  }

  // ───────────────────────────── GitHub 搜索 ─────────────────────────────

  /** 空输入时的默认检索：仓库搜索不解析 code 语法，这里只用 topic + 仓库名字段。 */
  static DEFAULT_QUERY = 'topic:agent-skills OR topic:claude-skills OR skill in:name';

  /**
   * 仓库搜索对 `OR` 的支持不稳定（同一条 OR 串经常返回 total_count=0），
   * 因此 0 命中时退回等价的 AND 组合，保证精选列表不空。
   */
  static FALLBACK_QUERY = 'topic:agent-skills topic:claude-skills skill in:name';

  /** 用户输入 → GitHub 查询串；空输入走默认主题检索。 */
  static buildQuery(q?: string): string {
    const term = (q ?? '').trim();
    if (!term) return SkillService.DEFAULT_QUERY;
    return `${term} skill`;
  }

  /**
   * GET /skills/github/search
   * - 无 token 时走匿名限额（10 req/min），失败一律返回 { items: [], error }，不抛 500。
   * - 60 秒内存缓存，命中直接回放（cached: true）。
   * - 默认检索 0 命中时退回 FALLBACK_QUERY（OR 语法不稳定），仍为 0 才返回空。
   */
  async searchGithub(q?: string, sort: 'stars' | 'updated' = 'stars', page = 1): Promise<GithubSearchResult> {
    const query = SkillService.buildQuery(q);
    const p = Math.max(1, Math.min(20, Math.floor(Number(page) || 1)));
    const key = `${query}|${sort}|${p}`;
    const hit = this.searchCache.get(key);
    if (hit && Date.now() - hit.at < SEARCH_CACHE_TTL_MS) {
      return { ...hit.value, cached: true };
    }

    let value = await this.requestSearch(query, sort, p);
    if (!value.error && !value.items.length && query === SkillService.DEFAULT_QUERY) {
      const alt = await this.requestSearch(SkillService.FALLBACK_QUERY, sort, p);
      if (!alt.error && alt.items.length) value = alt;
    }
    this.searchCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** 单次 GitHub 仓库搜索；任何异常都折叠成 { items: [], error }。 */
  private async requestSearch(query: string, sort: 'stars' | 'updated', p: number): Promise<GithubSearchResult> {
    const url =
      `${GITHUB_API}?q=${encodeURIComponent(query)}` +
      `&sort=${sort === 'updated' ? 'updated' : 'stars'}&order=desc&per_page=20&page=${p}`;

    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': 'metadream-skill-market',
    };
    // 配置中心 skill.github_token（env GITHUB_TOKEN 回落）有就用；没有走匿名限额，不阻塞。
    const githubToken = runtimeConfigString('skill.github_token').trim();
    if (githubToken) headers.authorization = `Bearer ${githubToken}`;

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), GITHUB_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers, signal: ctl.signal });
      if (!res.ok) {
        const detail =
          res.status === 403 || res.status === 429 ? 'GitHub 匿名搜索限额已用尽，稍后再试' : `GitHub 返回 ${res.status}`;
        this.logger.warn(`搜索失败：${detail} (${url})`);
        return { items: [], total: 0, query, cached: false, error: detail };
      }
      const json: any = await res.json();
      const items: GithubRepoItem[] = (Array.isArray(json?.items) ? json.items : []).map((it: any) => {
        const fullName = String(it?.full_name ?? '');
        const [owner, repo] = fullName.split('/');
        return {
          fullName,
          owner: it?.owner?.login ?? owner ?? '',
          repo: repo ?? '',
          description: String(it?.description ?? ''),
          stars: Number(it?.stargazers_count ?? 0),
          updatedAt: String(it?.updated_at ?? it?.pushed_at ?? ''),
          topics: Array.isArray(it?.topics) ? it.topics.slice(0, 8).map(String) : [],
          htmlUrl: String(it?.html_url ?? ''),
          defaultBranch: String(it?.default_branch ?? 'main'),
        };
      });
      return { items, total: Number(json?.total_count ?? items.length), query, cached: false };
    } catch (e: any) {
      const msg = e?.name === 'AbortError' ? 'GitHub 搜索超时（8s）' : `GitHub 搜索失败：${e?.message ?? '未知错误'}`;
      this.logger.warn(msg);
      return { items: [], total: 0, query, cached: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  // ───────────────────────────── 安装（模拟） ─────────────────────────────

  /** 校验来源：repo 必须 owner/repo；ref/subdir 若写成 URL 也走白名单，禁止路径穿越。 */
  private validateInput(dto: InstallSkillDto) {
    if (dto.source !== 'github') throw new BadRequestException('仅支持 GitHub 来源');
    if (!parseGithubRepo(dto.repo ?? '')) {
      throw new BadRequestException('无法识别 GitHub 来源，请粘贴仓库链接或 owner/repo');
    }
    for (const field of [dto.ref, dto.subdir]) {
      if (!field) continue;
      if (/^https?:\/\//i.test(field)) assertAllowedUrl(field);
      if (field.includes('..') || field.startsWith('/')) {
        throw new BadRequestException('ref/subdir 不允许绝对路径或路径穿越');
      }
    }
  }

  /** 保留原有模拟安装：不上网、不改变其它调用方行为。真实拉取走 installFromGithub。 */
  install(dto: InstallSkillDto): Skill {
    this.validateInput(dto);
    const { owner, repo } = parseGithubRepo(dto.repo)!;
    const m = mockManifest(owner, repo, dto.subdir);
    const sub = dto.subdir?.replace(/[^A-Za-z0-9-]+/g, '-').toLowerCase();
    const id = `gh-${owner}-${repo}${sub ? `-${sub}` : ''}`.toLowerCase();
    const skill: Skill = {
      id,
      name: m.name,
      description: m.description,
      source: 'github' as SkillSource,
      owner,
      repo,
      ref: dto.ref || 'main',
      subdir: dto.subdir || '',
      enabled: true,
      mountedSurfaces: [],
      sha256: m.sha256,
      displayName: this.skills.get(id)?.displayName,
      installedAt: now(),
    };
    this.skills.set(id, skill);
    this.persist(skill);
    return { ...skill, mountedSurfaces: [] };
  }

  // ─────────────────────── 真实安装：拉 raw SKILL.md ───────────────────────

  /** 拉一份文本 manifest；非文本、超 512KB、超时一律返回 null。 */
  private async fetchManifest(url: string): Promise<string | null> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), GITHUB_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: { accept: 'text/plain', 'user-agent': 'metadream-skill-market' },
        signal: ctl.signal,
      });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (ct && !/text\/|application\/octet-stream|application\/text/.test(ct)) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > MAX_MANIFEST_BYTES) return null;
      return buf.toString('utf8');
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * POST /skills/install-github
   * 真实联网：白名单 → 逐路径探测 SKILL.md → 解析 frontmatter → sha256 落库。
   * 失败返回 { ok:false, message }，不抛 500。安装后默认 enabled:false（用户自己启用）。
   */
  async installFromGithub(dto: InstallGithubDto): Promise<InstallGithubResult> {
    const parsed = parseGithubRepo(dto?.repo ?? '');
    if (!parsed) {
      return { ok: false, message: '无法识别 GitHub 来源，请粘贴仓库链接（如 https://github.com/owner/repo）或 owner/repo' };
    }
    const ref = (dto.ref ?? '').trim() || parsed.ref || '';
    const subdir = (dto.subdir ?? '').trim() || parsed.subdir || '';
    for (const field of [ref, subdir]) {
      if (!field) continue;
      if (field.includes('..') || field.startsWith('/')) {
        return { ok: false, message: 'ref/subdir 不允许绝对路径或路径穿越' };
      }
    }

    const { owner, repo } = parsed;
    const cleanSub = subdir.replace(/^\/+|\/+$/g, '');
    // 顺序：{ref||main} → {ref||master} → 指定 subdir → 仓库根目录
    const refs = ref ? [ref, ref === 'main' ? 'master' : 'main'] : ['main', 'master'];
    const subs = cleanSub ? [cleanSub, ''] : [''];

    let manifest: { raw: string; path: string; ref: string; subdir: string } | null = null;
    let sawBodyWithoutFrontmatter = false;
    for (const r of refs) {
      if (manifest) break;
      for (const s of subs) {
        const path = `${RAW_BASE}/${owner}/${repo}/${r}/${s ? `${s}/` : ''}SKILL.md`;
        assertAllowedUrl(path); // 白名单兜底（当前恒为 raw.githubusercontent.com）
        const raw = await this.fetchManifest(path);
        if (!raw) continue;
        const probe = parseFrontmatter(raw);
        if (probe.name || probe.description) {
          manifest = { raw, path, ref: r, subdir: s };
          break;
        }
        sawBodyWithoutFrontmatter = true;
      }
    }

    if (!manifest) {
      return {
        ok: false,
        message: sawBodyWithoutFrontmatter
          ? 'SKILL.md 缺少 frontmatter（name / description）'
          : '该仓库根目录没有 SKILL.md',
      };
    }

    const fm = parseFrontmatter(manifest.raw);
    const firstPara = (fm.body || '').split(/\n{2,}/).map((p) => p.trim()).find((p) => p && !p.startsWith('#'));
    const name = (fm.name || (manifest.subdir ? manifest.subdir.split('/').pop()! : repo) || repo).trim().slice(0, 80);
    const description = (fm.description || firstPara || `${owner}/${repo} 技能包`).replace(/\s+/g, ' ').trim().slice(0, 400);
    const digest = fullSha(manifest.raw);
    const surfaces = suggestSurfaces(description, name);
    const subSlug = manifest.subdir ? `-${manifest.subdir.replace(/[^A-Za-z0-9-]+/g, '-').toLowerCase()}` : '';
    const id = `gh-${owner}-${repo}${subSlug}`.toLowerCase();

    const skill: Skill = {
      id,
      name,
      description,
      source: 'github',
      owner,
      repo,
      ref: manifest.ref,
      subdir: manifest.subdir,
      enabled: false, // 「灵活选用」：装完不自动生效
      mountedSurfaces: [],
      sha256: digest,
      displayName: this.skills.get(id)?.displayName,
      installedAt: now(),
      manifestPath: manifest.path,
    };
    this.skills.set(id, skill);
    this.bodies.set(id, fm.body ?? '');
    this.persist(skill);
    this.logger.log(`已安装 ${id} ← ${manifest.path} (${digest.slice(0, 8)})`);

    return {
      ok: true,
      skill: { ...skill, mountedSurfaces: [] },
      surfaces,
      manifestPath: manifest.path,
      sha256: digest,
    };
  }

  // ───────────────────────────── 状态变更 ─────────────────────────────

  /** 改显示名：只动 display_name，id 与原始 name 标识不变；空 = 恢复原始名。 */
  rename(id: string, displayName?: string, ownerWs?: string): Skill | null {
    const s = this.skills.get(id);
    if (!s || !this.writable(s, ownerWs)) return null;
    const next = String(displayName ?? '').trim().slice(0, 80);
    s.displayName = next || undefined;
    this.persist(s);
    return { ...s, mountedSurfaces: [...s.mountedSurfaces] };
  }

  /** 详情/编辑保存：显示名、描述、正文可改；id 与原始 name 标识不变。 */
  update(id: string, patch: { displayName?: string; description?: string; body?: string; name?: string; surfaces?: string[]; enabled?: boolean }, ownerWs?: string): Skill | null {
    const s = this.skills.get(id);
    if (!s || !this.writable(s, ownerWs)) return null;
    if (patch.name !== undefined && s.ownerWorkspaceId) s.name = String(patch.name).trim().slice(0, 80) || s.name;
    if (patch.enabled !== undefined) s.enabled = !!patch.enabled;
    if (patch.surfaces !== undefined) {
      const surfaces = patch.surfaces.filter(isSkillSurface);
      for (const [key, m] of this.mountStore) if (m.skillId === id) { this.mountStore.delete(key); this.persistMount(id, m.surface, false); }
      s.mountedSurfaces = [...surfaces];
      for (const surface of surfaces) { this.mountStore.set(`${id}::${surface}`, { skillId: id, surface, enabled: true }); this.persistMount(id, surface, true); }
    }
    if (patch.displayName !== undefined) s.displayName = String(patch.displayName).trim().slice(0, 80) || undefined;
    if (patch.description !== undefined) s.description = String(patch.description).trim().slice(0, 1000);
    if (patch.body !== undefined) this.bodies.set(id, String(patch.body).slice(0, 524288));
    this.persist(s);
    return { ...s, mountedSurfaces: [...s.mountedSurfaces], body: this.bodies.get(id) ?? '' };
  }

  setEnabled(id: string, enabled: boolean, ownerWs?: string): Skill | null {
    const s = this.skills.get(id);
    if (!s || !this.writable(s, ownerWs)) return null;
    s.enabled = !!enabled;
    this.persist(s);
    return { ...s, mountedSurfaces: [...s.mountedSurfaces] };
  }

  remove(id: string, ownerWs?: string): Skill | null {
    const s = this.skills.get(id);
    if (!s || !this.writable(s, ownerWs)) return null;
    this.skills.delete(id);
    this.bodies.delete(id);
    for (const [key, m] of this.mountStore) if (m.skillId === id) this.mountStore.delete(key);
    try {
      this.db.run('DELETE FROM skill_mounts WHERE skill_id=?', id);
      this.db.run('DELETE FROM skills WHERE id=?', id);
    } catch (e) {
      this.logger.warn(`技能删除落库失败 ${id}: ${(e as Error).message}`);
    }
    return { ...s, mountedSurfaces: [...s.mountedSurfaces] };
  }

  setMount(id: string, surface: SkillSurface, enabled: boolean, ownerWs?: string): Skill | null {
    const s = this.skills.get(id);
    if (!s || !this.writable(s, ownerWs)) return null;
    if (!isSkillSurface(surface)) throw new BadRequestException(`未知环节：${surface}`);
    const key = `${id}::${surface}`;
    if (enabled) this.mountStore.set(key, { skillId: id, surface, enabled: true });
    else this.mountStore.delete(key);
    this.persistMount(id, surface, !!enabled);
    s.mountedSurfaces = Array.from(this.mountStore.values())
      .filter((m) => m.skillId === id && m.enabled)
      .map((m) => m.surface);
    return { ...s, mountedSurfaces: [...s.mountedSurfaces] };
  }

  mounts(): SkillMount[] {
    return Array.from(this.mountStore.values()).map((m) => ({ ...m }));
  }

  // ───────────────────────────── 本地导入（供 SkillImportService 写穿私有状态） ─────────────────────────────

  /** 导入判定用：读取原始技能（含 source / sha256 / enabled），不存在返回 undefined */
  raw(id: string): Skill | undefined {
    return this.skills.get(id);
  }

  /** 导入判定用：id 是否已被占用（含内置 / GitHub，前缀匹配用于副本编号） */
  isIdTaken(id: string): boolean {
    return this.skills.has(id);
  }

  /** 新建本地导入技能：写内存 + 正文 + 挂载 + 落库 */
  insertImported(input: {
    id: string;
    name: string;
    description: string;
    body: string;
    sha256: string;
    enabled: boolean;
    fileName: string;
    sizeBytes: number;
    importedAt: string;
    mounts: SkillSurface[];
  }): Skill {
    const skill: Skill = {
      id: input.id,
      name: input.name,
      description: input.description,
      source: 'local',
      enabled: !!input.enabled,
      mountedSurfaces: [...input.mounts],
      sha256: input.sha256,
      installedAt: input.importedAt,
      importedAt: input.importedAt,
      fileName: input.fileName,
      sizeBytes: input.sizeBytes,
      manifestPath: `local://${input.fileName}`,
    };
    this.skills.set(skill.id, skill);
    this.bodies.set(skill.id, input.body);
    for (const surface of input.mounts) {
      this.mountStore.set(`${skill.id}::${surface}`, { skillId: skill.id, surface, enabled: true });
      this.persistMount(skill.id, surface, true);
    }
    this.persist(skill);
    return { ...skill, mountedSurfaces: [...skill.mountedSurfaces], bodyLength: input.body.length };
  }

  /**
   * 覆盖已有本地技能：保留 id / enabled（除非显式要求启用）/ 挂载，只更新内容与校验字段。
   * 只允许 source === 'local'，调用方（SkillImportService）已校验，这里再挡一道。
   */
  overwriteImported(
    id: string,
    patch: { name: string; description: string; body: string; sha256: string; fileName: string; sizeBytes: number; importedAt: string },
    enableIfRequested: boolean,
  ): Skill | null {
    const s = this.skills.get(id);
    if (!s || s.source !== 'local') return null;
    s.name = patch.name;
    s.description = patch.description;
    s.sha256 = patch.sha256;
    s.fileName = patch.fileName;
    s.sizeBytes = patch.sizeBytes;
    s.importedAt = patch.importedAt;
    if (enableIfRequested) s.enabled = true;
    this.bodies.set(id, patch.body);
    this.persist(s);
    return { ...s, mountedSurfaces: [...s.mountedSurfaces], bodyLength: patch.body.length };
  }

  /** 渐进披露第一步：只给 name + description，不注入正文。global 对所有环节生效。 */
  context(surface?: string, workspaceId = ''): SkillContextItem[] {
    const out: SkillContextItem[] = [];
    const seen = new Set<string>();
    for (const m of this.mountStore.values()) {
      if (!m.enabled) continue;
      if (surface && m.surface !== surface && m.surface !== 'global') continue;
      const s = this.skills.get(m.skillId);
      if (!s || !s.enabled || seen.has(s.id) || !this.visible(s, workspaceId)) continue;
      seen.add(s.id);
      out.push({ name: s.displayName || s.name, description: s.description });
    }
    return out;
  }
}
