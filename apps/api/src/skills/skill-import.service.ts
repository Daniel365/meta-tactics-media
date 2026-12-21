import { BadRequestException, ConflictException, GoneException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SkillService } from './skill.service';
import { parseFrontmatter, suggestSurfaces } from './skill.service';
import { SkillSource, SkillSurface } from './skill.entity';

/**
 * 本地 SKILL.md 导入：prewiew 不落库、commit 一次性提交。
 *
 * 暂存批次放进程内 Map（不写库、不写盘）：服务重启即失效，TTL 10 分钟，
 * 最多保留 5 个未提交批次（超出淘汰最旧的）。这是「预览 → 用户确认 → 提交」
 * 三段交互的句柄，不是持久化数据。
 */

const MAX_FILES = 20;
const MAX_FILE_BYTES = 512 * 1024;
const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 5;
const NAME_MAX = 80;
const DESC_MAX = 400;

/** 匹配 .md / .markdown（文件名 SKILL.md 同样命中） */
const MD_RE = /\.(md|markdown)$/i;

type ImportAction = 'create' | 'copy' | 'overwrite' | 'skip';

export interface ImportCandidate {
  candidateId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  status: 'ok' | 'conflict' | 'invalid';
  reason?: string;
  parsed?: {
    name: string;
    description: string;
    bodyLength: number;
    nameFrom: 'frontmatter' | 'heading' | 'filename';
    descriptionFrom: 'frontmatter' | 'paragraph' | 'none';
  };
  suggestedSurfaces: SkillSurface[];
  conflictWith?: { id: string; name: string; source: SkillSource; sameContent: boolean };
  defaultAction: ImportAction;
  proposedId: string;
}

export interface ImportPreviewResponse {
  token: string;
  expiresAt: string;
  candidates: ImportCandidate[];
}

export interface CommitResult {
  candidateId: string;
  fileName: string;
  outcome: 'created' | 'overwritten' | 'copied' | 'skipped' | 'failed';
  id?: string;
  reason?: string;
}

export interface ImportCommitResponse {
  status: 'ok' | 'partial' | 'failed';
  results: CommitResult[];
}

interface StagedFile {
  candidate: ImportCandidate;
  /** 去 BOM 后的正文原文（含 frontmatter），原样保存不改写 */
  body: string;
}

interface StagedBatch {
  files: Map<string, StagedFile>;
  createdAt: number;
  used: boolean;
}

const now = () => new Date().toISOString();
const fullSha = (s: string) => createHash('sha256').update(s).digest('hex');

/** 宽松 slug：保留 Unicode 字母/数字（中文即字母），其余转 -，去首尾 -，限长 60 */
function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'skill'
  );
}

/** 严格 UTF-8 解码：非法序列抛错，不用 toString('utf8') 的静默替换 */
function decodeUtf8(buf: Buffer): string {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return decoder.decode(buf).replace(/^\uFEFF/, '');
}

/** 从正文取第一个非标题、非空行作为描述兜底 */
function firstParagraph(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^#{1,6}\s/.test(t) || /^---\s*$/.test(t)) continue;
    return t.replace(/^[-*+]\s+/, '').trim();
  }
  return '';
}

@Injectable()
export class SkillImportService {
  private readonly logger = new Logger(SkillImportService.name);
  private readonly batches = new Map<string, StagedBatch>();
  private seq = 0;

  constructor(private readonly skills: SkillService) {}

  /** 清理过期批次 + 超出上限淘汰最旧，返回是否还有空间 */
  private sweep(): void {
    const t = Date.now();
    for (const [token, batch] of this.batches) {
      if (t - batch.createdAt > TOKEN_TTL_MS || batch.used) this.batches.delete(token);
    }
    while (this.batches.size >= MAX_PENDING) {
      const oldest = Array.from(this.batches.entries()).sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (!oldest) break;
      this.batches.delete(oldest[0]);
    }
  }

  /**
   * 第一段：解析预览，不落库、不写盘。
   * 逐候选独立校验：一个失败不影响其他候选，非法候选 status='invalid' 且 reason 明确。
   */
  preview(files: Array<{ originalname?: string; buffer?: Buffer; size?: number }>): ImportPreviewResponse {
    if (!Array.isArray(files) || !files.length) throw new BadRequestException('请选择要导入的文件');
    if (files.length > MAX_FILES) throw new BadRequestException(`单次最多导入 ${MAX_FILES} 个文件`);

    const candidates: ImportCandidate[] = [];
    const staged = new Map<string, StagedFile>();

    for (const file of files) {
      const fileName = String(file?.originalname ?? '').split(/[\\/]/).pop() || 'SKILL.md';
      const buf = file?.buffer;
      const sizeBytes = Number(file?.size ?? buf?.byteLength ?? 0);
      const candidateId = `cand_${Date.now().toString(36)}_${++this.seq}`;

      // 1) 扩展名
      if (!MD_RE.test(fileName)) {
        candidates.push({
          candidateId,
          fileName,
          sizeBytes,
          sha256: '',
          status: 'invalid',
          reason: '只支持 .md 文件',
          suggestedSurfaces: [],
          defaultAction: 'create',
          proposedId: '',
        });
        continue;
      }
      // 2) 单文件大小
      if (sizeBytes > MAX_FILE_BYTES) {
        candidates.push({
          candidateId,
          fileName,
          sizeBytes,
          sha256: '',
          status: 'invalid',
          reason: '超过 512 KB',
          suggestedSurfaces: [],
          defaultAction: 'create',
          proposedId: '',
        });
        continue;
      }
      if (!buf) {
        candidates.push({
          candidateId,
          fileName,
          sizeBytes: 0,
          sha256: '',
          status: 'invalid',
          reason: '文件为空',
          suggestedSurfaces: [],
          defaultAction: 'create',
          proposedId: '',
        });
        continue;
      }

      // 3) UTF-8 / BOM / 空文件
      let text: string;
      try {
        text = decodeUtf8(buf);
      } catch {
        candidates.push({
          candidateId,
          fileName,
          sizeBytes,
          sha256: '',
          status: 'invalid',
          reason: '需要 UTF-8 编码',
          suggestedSurfaces: [],
          defaultAction: 'create',
          proposedId: '',
        });
        continue;
      }
      if (!text.trim()) {
        candidates.push({
          candidateId,
          fileName,
          sizeBytes,
          sha256: '',
          status: 'invalid',
          reason: '文件为空',
          suggestedSurfaces: [],
          defaultAction: 'create',
          proposedId: '',
        });
        continue;
      }

      // 4) 解析 name / description（回退链）
      const fm = parseFrontmatter(text);
      const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim();
      const baseName = fileName.replace(MD_RE, '');
      let name = '';
      let nameFrom: 'frontmatter' | 'heading' | 'filename' = 'filename';
      if (fm.name?.trim()) {
        name = fm.name.trim();
        nameFrom = 'frontmatter';
      } else if (heading) {
        name = heading;
        nameFrom = 'heading';
      } else {
        name = baseName;
        nameFrom = 'filename';
      }
      name = name.slice(0, NAME_MAX) || baseName.slice(0, NAME_MAX);

      let description = '';
      let descriptionFrom: 'frontmatter' | 'paragraph' | 'none' = 'none';
      if (fm.description?.trim()) {
        description = fm.description.trim();
        descriptionFrom = 'frontmatter';
      } else {
        const para = firstParagraph(fm.body || text);
        if (para) {
          description = para;
          descriptionFrom = 'paragraph';
        }
      }
      description = description.slice(0, DESC_MAX);

      const bodyLength = (fm.body || text).length;
      const sha256 = fullSha(text);
      const surfaceGuess = suggestSurfaces(description, name);

      // 5) 冲突判定：id 规则 local-<slug>，同内容默认 skip，本地同名默认 copy
      const baseId = `local-${slug(name)}`;
      const existing = this.skills.raw(baseId);
      let status: 'ok' | 'conflict' = 'ok';
      let defaultAction: ImportAction = 'create';
      let proposedId = baseId;
      let conflictWith: ImportCandidate['conflictWith'];

      if (existing) {
        const sameContent = (existing.sha256 ?? '') === sha256;
        status = 'conflict';
        conflictWith = { id: existing.id, name: existing.name, source: existing.source, sameContent };
        if (sameContent) {
          defaultAction = 'skip';
          proposedId = existing.id;
        } else {
          defaultAction = 'copy';
          proposedId = this.nextCopyId(baseId);
        }
      }

      const candidate: ImportCandidate = {
        candidateId,
        fileName,
        sizeBytes,
        sha256,
        status,
        parsed: { name, description, bodyLength, nameFrom, descriptionFrom },
        suggestedSurfaces: surfaceGuess,
        conflictWith,
        defaultAction,
        proposedId,
      };
      candidates.push(candidate);
      staged.set(candidateId, { candidate, body: text });
    }

    // 6) 暂存批次（只在内存）
    this.sweep();
    const token = `imp_${Date.now().toString(36)}_${++this.seq}_${Math.random().toString(36).slice(2, 8)}`;
    const createdAt = Date.now();
    this.batches.set(token, { files: staged, createdAt, used: false });

    return {
      token,
      expiresAt: new Date(createdAt + TOKEN_TTL_MS).toISOString(),
      candidates,
    };
  }

  /** 副本 id：local-slug-2 / -3 …取最小可用正整数 */
  private nextCopyId(baseId: string): string {
    let n = 2;
    while (this.skills.isIdTaken(`${baseId}-${n}`)) n++;
    return `${baseId}-${n}`;
  }

  /** 第二段：一次性提交。token 用后即废；逐条独立落库，失败不影响其他条。 */
  commit(payload: {
    token: string;
    items: Array<{ candidateId: string; action: ImportAction; enable?: boolean; mounts?: string[] }>;
  }): ImportCommitResponse {
    const batch = this.batches.get(String(payload?.token ?? ''));
    if (!batch) throw new GoneException({ code: 'IMPORT_TOKEN_EXPIRED', message: '预览已过期，请重新选择文件' });
    if (batch.used) throw new ConflictException({ code: 'IMPORT_TOKEN_USED', message: '该预览批次已提交' });
    if (Date.now() - batch.createdAt > TOKEN_TTL_MS) {
      this.batches.delete(payload.token);
      throw new GoneException({ code: 'IMPORT_TOKEN_EXPIRED', message: '预览已过期，请重新选择文件' });
    }
    // 先标记 used，防止并发/重复提交
    batch.used = true;

    const results: CommitResult[] = [];
    let succeeded = 0;
    let failed = 0;

    for (const item of payload.items ?? []) {
      const staged = batch.files.get(String(item?.candidateId ?? ''));
      if (!staged) {
        results.push({
          candidateId: String(item?.candidateId ?? ''),
          fileName: '',
          outcome: 'failed',
          reason: '候选不存在或已过期',
        });
        failed++;
        continue;
      }
      const { candidate, body } = staged;
      const fileName = candidate.fileName;
      const parsed = candidate.parsed!;
      const action = item.action;

      // invalid 候选不允许提交
      if (candidate.status === 'invalid') {
        results.push({ candidateId: candidate.candidateId, fileName, outcome: 'failed', reason: candidate.reason ?? '文件无效' });
        failed++;
        continue;
      }
      // skip：内容相同或用户跳过
      if (action === 'skip') {
        results.push({ candidateId: candidate.candidateId, fileName, outcome: 'skipped', reason: candidate.conflictWith?.sameContent ? '内容相同' : '用户跳过' });
        continue;
      }

      const mounts = Array.from(new Set(item.mounts ?? candidate.suggestedSurfaces)).filter((s): s is SkillSurface =>
        (['sources', 'writing', 'production', 'cover', 'repurpose', 'publish', 'copilot', 'agentic', 'global'] as string[]).includes(s),
      );
      const enable = item.enable === true;
      const importedAt = now();

      try {
        if (action === 'overwrite') {
          // 再次校验：只能覆盖本地技能
          const targetId = candidate.conflictWith?.id;
          const target = targetId ? this.skills.raw(targetId) : undefined;
          if (!target || target.source !== 'local') {
            results.push({ candidateId: candidate.candidateId, fileName, outcome: 'failed', reason: '只能覆盖本地导入的技能' });
            failed++;
            continue;
          }
          const skill = this.skills.overwriteImported(
            target.id,
            {
              name: parsed.name,
              description: parsed.description,
              body,
              sha256: candidate.sha256,
              fileName,
              sizeBytes: candidate.sizeBytes,
              importedAt,
            },
            enable,
          );
          if (!skill) {
            results.push({ candidateId: candidate.candidateId, fileName, outcome: 'failed', reason: '覆盖失败：技能不存在' });
            failed++;
            continue;
          }
          results.push({ candidateId: candidate.candidateId, fileName, outcome: 'overwritten', id: skill.id });
          succeeded++;
        } else if (action === 'copy') {
          // 副本 id 在提交时重新取，避免预览后到提交间被占用
          const baseId = `local-${slug(parsed.name)}`;
          const id = this.nextCopyId(baseId);
          const skill = this.skills.insertImported({
            id,
            name: parsed.name,
            description: parsed.description,
            body,
            sha256: candidate.sha256,
            enabled: enable,
            fileName,
            sizeBytes: candidate.sizeBytes,
            importedAt,
            mounts,
          });
          results.push({ candidateId: candidate.candidateId, fileName, outcome: 'copied', id: skill.id });
          succeeded++;
        } else {
          // create：id 若被占用（并发导入）退化为副本
          let id = candidate.proposedId || `local-${slug(parsed.name)}`;
          if (this.skills.isIdTaken(id)) id = this.nextCopyId(id);
          const skill = this.skills.insertImported({
            id,
            name: parsed.name,
            description: parsed.description,
            body,
            sha256: candidate.sha256,
            enabled: enable,
            fileName,
            sizeBytes: candidate.sizeBytes,
            importedAt,
            mounts,
          });
          results.push({ candidateId: candidate.candidateId, fileName, outcome: 'created', id: skill.id });
          succeeded++;
        }
      } catch (e) {
        this.logger.warn(`导入落库失败 ${fileName}: ${(e as Error).message}`);
        results.push({ candidateId: candidate.candidateId, fileName, outcome: 'failed', reason: (e as Error).message });
        failed++;
      }
    }

    const status = failed === 0 ? 'ok' : succeeded > 0 ? 'partial' : 'failed';
    return { status, results };
  }
}
