import {
  BadRequestException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { ComplianceService } from '../compliance/compliance.service';
import { RepurposeService } from '../repurpose/repurpose.service';
import { ReviewService } from '../review/review.service';
import { runtimeConfigNumber, runtimeConfigString } from '../config-center/runtime-config';
import {
  CONTENT_KIND_LABELS, PUBLISH_PLATFORMS, PUBLISH_PLATFORM_MAP, hasCompliance, hasReview, mpPlatformFor,
  platformsForKind, type PublishContentKind,
} from './publish.platforms';
import {
  cardSetHash, normalizeCards, renderXhsCards, synthesizeCards, type XhsCard,
} from './xhs-cards.renderer';
import { coverHash, coverSubtitle, renderCoverPng } from './cover.renderer';
import { checkPluginGate } from '../plugins/plugin-gate';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/** 签名媒体链接有效期（分钟） */
export const MEDIA_TTL_MIN = 30;

/** 媒体直链允许的两个目录：成片产物（production）与发布用图卡等派生资产（publish） */
type MediaDir = 'production' | 'publish';

export interface PublishAccountRow {
  id: string;
  workspace_id: string;
  platform: string;
  mp_account_key: string;
  account_id: string;
  nickname: string;
  avatar_url: string;
  profile_url: string;
  detect_source: string;
  bound_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublishJobRow {
  id: string;
  workspace_id: string;
  source_type: string;
  source_id: string;
  mode: string;
  payload: string;
  status: string;
  error: string;
  /** P1：重试来源任务 id（非重试任务为空串） */
  retry_of: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublishJobItemRow {
  id: string;
  job_id: string;
  workspace_id: string;
  platform: string;
  mp_platform: string;
  mp_account_key: string;
  account_id: string;
  account_verified: number;
  status: string;
  error: string;
  /** 逐平台回执附加信息（P1：{ url?, at? }），JSON 字符串 */
  result: string;
  updated_at: string;
}

interface ResolvedSource {
  source_type: 'production' | 'repurpose' | 'content';
  source_id: string;
  content_kind: PublishContentKind;
  title: string;
  content: string;
  excerpt: string;
  tags: string[];
  /** production: 成片文件名（data/production/<ws>/<name>） */
  video_name?: string;
  /** production: 成片画幅（9:16 / 21:9 …），发布时用来决定封面比例 */
  video_ratio?: string;
  /** repurpose: 排版 HTML 片段（article 用） */
  html_content?: string;
  /** repurpose: 原始 format */
  format?: string;
  /** 素材缺口说明（缺媒体 → preflight 直接拦） */
  media_missing?: string;
  /** repurpose(xiaohongshu): 文字卡数据，发布时渲染成 PNG 随图文上传 */
  cards?: XhsCard[];
  /** 图卡主题（沿用 repurpose 产物的 theme） */
  card_theme?: string;
  /** 图卡比例（如 3:4 / 9:21，沿用产物首张卡片的 ratio） */
  card_ratio?: string;
}

interface Blocker { code: string; message: string }

interface NormalizedOverrides {
  title?: string;
  content?: string;
  tags?: string[];
}

const safeParse = (text: string): any => {
  try { return JSON.parse(text); } catch { return null; }
};

const escapeHtml = (s: string) => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/** 极简 markdown → 纯文本（给 digest 用，不追求排版还原） */
const markdownToPlain = (md: string) => String(md ?? '')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^#{1,6}\s+/gm, '')
  .replace(/^>\s?/gm, '')
  .replace(/^[-*+]\s+/gm, '')
  .replace(/(\*\*|__|`)/g, '')
  .trim();

/** 极简 markdown → HTML（repurpose 之外的内容源兜底，公众号等富文本编辑器可直接粘贴） */
const markdownToHtml = (md: string) => String(md ?? '')
  .split(/\n{2,}/)
  .map((block) => {
    const t = block.trim();
    if (!t) return '';
    if (t.startsWith('### ')) return `<h3>${escapeHtml(t.slice(4))}</h3>`;
    if (t.startsWith('## ')) return `<h2>${escapeHtml(t.slice(3))}</h2>`;
    if (t.startsWith('# ')) return `<h1>${escapeHtml(t.slice(2))}</h1>`;
    if (t.startsWith('> ')) return `<blockquote>${escapeHtml(t.slice(2))}</blockquote>`;
    return `<p>${escapeHtml(t).replace(/\n/g, '<br>')}</p>`;
  })
  .join('\n');

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  srt: 'application/x-subrip',
};

const contentTypeOf = (name: string) => {
  const ext = path.extname(name).toLowerCase().replace(/^\./, '');
  return CONTENT_TYPE_BY_EXT[ext] ?? 'application/octet-stream';
};

const normalizeOverrides = (input: any): NormalizedOverrides => {
  const out: NormalizedOverrides = {};
  if (!input || typeof input !== 'object') return out;
  if (typeof input.title === 'string') {
    const t = input.title.trim().slice(0, 200);
    if (t) out.title = t;
  }
  if (typeof input.content === 'string') out.content = input.content.slice(0, 50000);
  if (Array.isArray(input.tags)) {
    out.tags = input.tags.map((t: any) => String(t ?? '').trim()).filter(Boolean).slice(0, 12);
  } else if (typeof input.tags === 'string') {
    out.tags = input.tags.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
  }
  return out;
};

/**
 * 一键发布（P0）：账号绑定、发布前预检、构建 MultiPost SyncData、发布任务记录与签名媒体直链。
 *
 * 协议与平台映射见 docs/MULTIPOST_PUBLISH_PLAN.md / docs/ONE_CLICK_PUBLISH_PLAN.md。
 * 浏览器侧真正执行发布的是 MultiPost-Extension（本机 Chrome 扩展），后端不保存任何 cookie / token。
 */
@Injectable()
export class PublishService implements OnModuleInit {
  private readonly logger = new Logger(PublishService.name);
  private mediaSecret = '';

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly compliance: ComplianceService,
    private readonly repurpose: RepurposeService,
    private readonly review: ReviewService,
  ) {}

  onModuleInit() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS publish_accounts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        mp_account_key TEXT NOT NULL,
        account_id TEXT DEFAULT '',
        nickname TEXT NOT NULL,
        avatar_url TEXT DEFAULT '',
        profile_url TEXT DEFAULT '',
        detect_source TEXT NOT NULL DEFAULT 'manual',
        bound_by TEXT,
        created_at TEXT,
        updated_at TEXT,
        UNIQUE(workspace_id, platform)
      );
      CREATE TABLE IF NOT EXISTS publish_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // 统一流水线：publish_jobs / publish_job_items 已删除，发布进度收口到 content_threads.publish。
    this.mediaSecret = this.loadMediaSecret();
    this.logger.log(`publish module ready (${PUBLISH_PLATFORMS.length} platforms)`);
  }

  private ensureColumn(table: string, column: string, ddl: string) {
    const cols = this.db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      } catch {
        /* 并发启动时另一个进程已加过，忽略 */
      }
    }
  }

  /** 签名密钥：优先配置中心（DB > env PUBLISH_MEDIA_SECRET 回落），否则生成一次并落库（重启不失效） */
  private loadMediaSecret(): string {
    const fromConfig = runtimeConfigString('publish.media_secret').trim();
    if (fromConfig) return fromConfig;
    const row = this.db.get<{ value: string }>('SELECT value FROM publish_meta WHERE key = ?', 'media_secret');
    if (row?.value) return row.value;
    const secret = randomBytes(32).toString('hex');
    this.db.run('INSERT OR REPLACE INTO publish_meta (key, value) VALUES (?, ?)', 'media_secret', secret);
    return secret;
  }

  /** 当前生效密钥现读：后台改 publish.media_secret 后新签链接立即用新密钥（旧链接随之失效） */
  private currentMediaSecret(): string {
    return runtimeConfigString('publish.media_secret').trim() || this.mediaSecret;
  }

  /* ------------------------------------------------------------------ meta */

  meta() {
    return {
      platforms: PUBLISH_PLATFORMS.map((p) => ({
        key: p.key,
        label: p.label,
        mp_account_key: p.mpAccountKey,
        detectable: p.detectable,
        targets: p.targets,
        compliance: hasCompliance(p.key),
        review: hasReview(p.key),
      })),
      content_kinds: Object.entries(CONTENT_KIND_LABELS).map(([key, label]) => ({ key, label })),
      media_ttl_minutes: MEDIA_TTL_MIN,
    };
  }

  /* -------------------------------------------------------------- accounts */

  private serializeAccount(r: PublishAccountRow) {
    const def = PUBLISH_PLATFORM_MAP[r.platform];
    return {
      id: r.id,
      platform: r.platform,
      label: def?.label ?? r.platform,
      mp_account_key: r.mp_account_key || def?.mpAccountKey || '',
      detectable: def?.detectable ?? false,
      account_id: r.account_id ?? '',
      nickname: r.nickname,
      avatar_url: r.avatar_url ?? '',
      profile_url: r.profile_url ?? '',
      detect_source: r.detect_source,
      bound_by: r.bound_by,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  listAccounts(workspaceId: string) {
    return this.db
      .all<PublishAccountRow>('SELECT * FROM publish_accounts WHERE workspace_id = ? ORDER BY created_at ASC', workspaceId)
      .map((r) => this.serializeAccount(r));
  }

  bindAccount(workspaceId: string, userId: string | undefined, body: any) {
    const platform = String(body?.platform ?? '');
    const def = PUBLISH_PLATFORM_MAP[platform];
    if (!def) throw new BadRequestException('不支持的发布平台');
    const detectSource = body?.detect_source === 'extension' ? 'extension' : 'manual';
    const accountId = String(body?.account_id ?? '').trim().slice(0, 120);
    if (detectSource === 'extension' && !accountId) {
      throw new BadRequestException('扩展识别绑定缺少账号 ID，请重新检测浏览器账号');
    }
    const avatarUrl = String(body?.avatar_url ?? '').trim().slice(0, 500);
    const profileUrl = String(body?.profile_url ?? '').trim().slice(0, 500);
    let nickname = String(body?.nickname ?? '').trim().slice(0, 80);
    if (!nickname && detectSource === 'extension') nickname = accountId.slice(0, 80);
    if (!nickname) throw new BadRequestException('请填写账号昵称');
    const ts = now();
    const existing = this.db.get<PublishAccountRow>(
      'SELECT * FROM publish_accounts WHERE workspace_id = ? AND platform = ?', workspaceId, platform,
    );
    if (existing) {
      this.db.run(
        `UPDATE publish_accounts SET mp_account_key=?, account_id=?, nickname=?, avatar_url=?, profile_url=?,
           detect_source=?, bound_by=?, updated_at=? WHERE id=?`,
        def.mpAccountKey, accountId, nickname, avatarUrl, profileUrl, detectSource, userId ?? null, ts, existing.id,
      );
      return this.serializeAccount(this.db.get<PublishAccountRow>('SELECT * FROM publish_accounts WHERE id = ?', existing.id)!);
    }
    const id = `pa_${uid()}`;
    this.db.run(
      `INSERT INTO publish_accounts
         (id, workspace_id, platform, mp_account_key, account_id, nickname, avatar_url, profile_url, detect_source, bound_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, workspaceId, platform, def.mpAccountKey, accountId, nickname, avatarUrl, profileUrl, detectSource, userId ?? null, ts, ts,
    );
    return this.serializeAccount(this.db.get<PublishAccountRow>('SELECT * FROM publish_accounts WHERE id = ?', id)!);
  }

  unbindAccount(workspaceId: string, accountRowId: string) {
    const row = this.db.get<PublishAccountRow>(
      'SELECT * FROM publish_accounts WHERE id = ? AND workspace_id = ?', accountRowId, workspaceId,
    );
    if (!row) throw new NotFoundException('账号绑定不存在');
    this.db.run('DELETE FROM publish_accounts WHERE id = ? AND workspace_id = ?', accountRowId, workspaceId);
    return { ok: true, id: accountRowId };
  }

  /* ---------------------------------------------------------------- source */

  private resolveSource(workspaceId: string, sourceType: string, sourceId: string): ResolvedSource {
    if (!sourceType || !sourceId) throw new BadRequestException('缺少 source_type / source_id');

    if (sourceType === 'production') {
      const row = this.content.productionAsPublishSource(workspaceId, sourceId);
      if (!row) throw new NotFoundException('成片任务不存在');
      if (row.status !== 'success' || !row.output_name) {
        throw new BadRequestException('成片尚未生成完成，不能发布');
      }
      const title = String(row.title || '未命名成片');
      const content = String(row.script || '');
      let mediaMissing: string | undefined;
      const dir = this.workspaceDir(workspaceId);
      const target = path.resolve(dir, path.basename(String(row.output_name)));
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        mediaMissing = '成片文件已不存在，请回到成片页重新生成后再发布';
      }
      return {
        source_type: 'production',
        source_id: sourceId,
        content_kind: 'video',
        title,
        content,
        excerpt: content.slice(0, 120),
        tags: [],
        video_name: String(row.output_name),
        video_ratio: String(row.ratio || ''),
        media_missing: mediaMissing,
      };
    }

    if (sourceType === 'repurpose') {
      let out: any;
      try {
        out = this.repurpose.detail(sourceId, workspaceId);
      } catch {
        throw new NotFoundException('多端内容不存在');
      }
      const title = String(out.title || '未命名内容');
      const content = String(out.body || '');
      const format = String(out.format || '');
      if (format === 'xiaohongshu') {
        // 图卡是 xhsCards 产出的文字卡（heading/text + 用户选的 ratio），发布时由渲染器转成 PNG
        const rawImages = Array.isArray(out.images) ? out.images : [];
        const cards = normalizeCards(rawImages);
        const ratio = String(rawImages.find((c: any) => c && typeof c.ratio === 'string' && c.ratio.trim())?.ratio ?? '3:4');
        return {
          source_type: 'repurpose',
          source_id: sourceId,
          content_kind: 'dynamic',
          title,
          content,
          excerpt: content.slice(0, 120),
          tags: [],
          format,
          cards,
          card_theme: String(out.theme || 'classic_blue'),
          card_ratio: ratio,
        };
      }
      let htmlContent = '';
      try {
        const full = this.repurpose.renderHtml(sourceId, undefined, workspaceId);
        const m = full.match(/<article>([\s\S]*?)<\/article>/);
        htmlContent = m ? m[1] : markdownToHtml(content);
      } catch {
        htmlContent = markdownToHtml(content);
      }
      return {
        source_type: 'repurpose',
        source_id: sourceId,
        content_kind: 'article',
        title,
        content,
        excerpt: content.slice(0, 120),
        tags: [],
        format,
        html_content: htmlContent,
      };
    }

    if (sourceType === 'content') {
      const row = this.content.getContent(workspaceId, sourceId);
      if (!row) throw new NotFoundException('稿件不存在');
      const title = String(row.title || '未命名稿件');
      const content = String(row.body || '');
      if (!content.trim()) throw new BadRequestException('稿件正文为空，不能发布');
      return {
        source_type: 'content',
        source_id: sourceId,
        content_kind: 'dynamic',
        title,
        content,
        excerpt: content.slice(0, 120),
        tags: [],
      };
    }

    throw new BadRequestException('不支持的发布来源');
  }

  /* ------------------------------------------------------------- preflight */

  preflight(workspaceId: string, body: any) {
    const sourceType = String(body?.source_type ?? '');
    const sourceId = String(body?.source_id ?? '');
    const source = this.resolveSource(workspaceId, sourceType, sourceId);
    const requested: string[] = Array.isArray(body?.platforms)
      ? [...new Set<string>(body.platforms.map((x: any) => String(x ?? '')).filter(Boolean))]
      : [];
    const overrides = normalizeOverrides(body?.overrides);
    const title = overrides.title ?? source.title;
    const content = overrides.content ?? source.content;
    const available = platformsForKind(source.content_kind);
    const accounts = new Map(this.listAccounts(workspaceId).map((a) => [a.platform, a]));
    const platforms = requested.map((key) => this.preflightPlatform(workspaceId, source, key, accounts, title, content, requested));
    return {
      ok: platforms.every((p) => !p.blockers.length),
      source: {
        source_type: source.source_type,
        source_id: source.source_id,
        content_kind: source.content_kind,
        content_kind_label: CONTENT_KIND_LABELS[source.content_kind],
        format: source.format ?? null,
        default_title: source.title,
        default_content: source.content,
        default_tags: source.tags,
        excerpt: source.excerpt,
        media_missing: source.media_missing ?? null,
      },
      available,
      platforms,
    };
  }

  private preflightPlatform(
    workspaceId: string,
    source: ResolvedSource,
    key: string,
    accounts: Map<string, any>,
    title: string,
    content: string,
    requested: string[] = [],
  ) {
    const def = PUBLISH_PLATFORM_MAP[key];
    const blockers: Blocker[] = [];
    const warnings: Blocker[] = [];
    if (!def) {
      return {
        platform: key,
        label: key,
        mp_platform: null,
        detectable: false,
        supported: false,
        account: null,
        blockers: [{ code: 'platform_unknown', message: '不支持的发布平台' }] as Blocker[],
        warnings,
        compliance: null,
      };
    }
    const mp = mpPlatformFor(key, source.content_kind) ?? null;
    if (!mp) {
      blockers.push({
        code: 'platform_unsupported_type',
        message: `${def.label}不支持发布${CONTENT_KIND_LABELS[source.content_kind]}`,
      });
    }
    const acc = accounts.get(key) ?? null;
    if (!acc) {
      blockers.push({ code: 'account_unbound', message: `未绑定${def.label}账号` });
    }
    if (source.media_missing) {
      blockers.push({ code: 'media_unavailable', message: source.media_missing });
    }
    if (source.content_kind === 'video' && !source.media_missing) {
      const ratio = this.coverRatioFor('video', requested, source);
      const art = this.findCoverArtwork(workspaceId, title || source.title, ratio, content);
      warnings.push({
        code: 'cover_rendered',
        message: art
          ? `将使用封面页生成的封面图（${ratio}）随视频一起上传`
          : `将自动生成封面图（${ratio}）随视频一起上传`,
      });
    }
    if (source.content_kind === 'article') {
      const ratio = this.coverRatioFor('article', requested, source);
      warnings.push({
        code: 'cover_rendered',
        message: `将自动生成封面图（${ratio}${ratio === '2.35:1' ? ' 公众号头图比例' : ''}）随文章一起上传`,
      });
    }
    if (source.content_kind === 'dynamic' && !source.media_missing) {
      const cardCount = source.cards?.length ?? 0;
      if (cardCount > 0) {
        warnings.push({
          code: 'cards_rendered',
          message: `将把 ${cardCount} 张图卡渲染成 PNG 随图文一起上传（${source.card_ratio || '3:4'}）`,
        });
      } else if (key === 'xiaohongshu') {
        if (!content.trim()) {
          blockers.push({ code: 'media_unavailable', message: '没有可生成小红书图卡的文案' });
        } else {
          warnings.push({
            code: 'cards_rendered',
            message: '将按文案自动生成图卡并渲染成 PNG 随图文一起上传（3:4）',
          });
        }
      }
    }
    if (key === 'xiaohongshu' && title.length > 20) {
      warnings.push({ code: 'title_too_long', message: `小红书标题建议不超过 20 字（当前 ${title.length} 字）` });
    }
    if (key === 'weibo' && content.length > 2000) {
      warnings.push({ code: 'content_too_long', message: `微博正文超过 2000 字（当前 ${content.length} 字），超出部分可能被截断` });
    }

    let compliance: any = null;
    if (hasCompliance(key)) {
      const report = this.compliance.check(workspaceId, [title, content].filter(Boolean).join('\n'), {
        platforms: [key],
        persist: false,
      });
      const blockHits = report.hits.filter((h) => h.level === 'block');
      const warnHits = report.hits.filter((h) => h.level === 'warn');
      compliance = {
        verdict: report.verdict,
        summary: report.summary,
        top: [...blockHits, ...warnHits].slice(0, 5).map((h) => ({
          word: h.word, level: h.level, label: h.label, suggestion: h.suggestion,
        })),
      };
      if (report.summary.block > 0) {
        const words = [...new Set(blockHits.map((h) => h.word))].slice(0, 3).join('、');
        blockers.push({
          code: 'compliance_blocked',
          message: `违禁词检测未通过：${report.summary.block} 处必拦${words ? `（${words}）` : ''}，请先改写`,
        });
      } else if (report.summary.warn > 0) {
        const words = [...new Set(warnHits.map((h) => h.word))].slice(0, 3).join('、');
        warnings.push({
          code: 'compliance_review',
          message: `有 ${report.summary.warn} 处需复审用语${words ? `（${words}）` : ''}，发布前请确认`,
        });
      }
    }
    if (acc && !def.detectable) {
      warnings.push({
        code: 'account_unverified',
        message: '该平台账号扩展无法自动校验，发布前请确认浏览器里登录的就是这个账号',
      });
    }

    return {
      platform: key,
      label: def.label,
      mp_platform: mp,
      detectable: def.detectable,
      supported: !!mp,
      account: acc
        ? {
          id: acc.id,
          nickname: acc.nickname,
          account_id: acc.account_id,
          avatar_url: acc.avatar_url,
          profile_url: acc.profile_url,
          detect_source: acc.detect_source,
          detect_source_label: acc.detect_source === 'extension' ? '扩展识别' : '手动登记',
        }
        : null,
      blockers,
      warnings,
      compliance,
    };
  }

  /* --------------------------------------------------------------- covers */

  /** 封面比例：视频跟随成片画幅；文章有公众号 → 2.35:1 头图，否则 16:9 */
  private coverRatioFor(kind: 'video' | 'article', platforms: string[], source: ResolvedSource): string {
    if (kind === 'video') {
      const r = String(source.video_ratio || '').trim();
      return /^\d+(?:\.\d+)?\s*:\s*\d+(?:\.\d+)?$/.test(r) ? r.replace(/\s+/g, '') : '9:16';
    }
    return (platforms ?? []).includes('wechat') ? '2.35:1' : '16:9';
  }

  /**
   * 发布用封面：按标题 + 正文首句渲染 PNG 落盘 + 签名直链（FileData）。
   * 成片走深色大字压边风格、文章走浅色纸张风格；文件名按内容哈希，重复发布 / 重试复用。
   */
  /**
   * 04 封面页生成的封面（content_threads.cover.images[].file，落在 data/publish/<ws>）。
   * 成片发布时若封面页为同一标题 / 同一文稿生成过同比例封面，直接沿用该 PNG，不再自动重绘。
   */
  private findCoverArtwork(workspaceId: string, title: string, ratio: string, script: string): string | null {
    const t = String(title ?? '').trim();
    const sc = String(script ?? '').trim();
    if (!t && !sc) return null;
    const rows: any[] = this.content.coverCandidates(workspaceId, 30);
    for (const row of rows) {
      const payload = safeParse(row.payload) ?? {};
      const sameTitle = !!t && String(payload.title ?? '').trim() === t;
      const sameScript = !!sc && String(payload.script ?? '').trim() === sc;
      if (!sameTitle && !sameScript) continue;
      const images = safeParse(row.images);
      if (!Array.isArray(images)) continue;
      for (const img of images as any[]) {
        if (!img || img.placeholder || typeof img.file !== 'string') continue;
        if (String(img.ratio ?? '').trim() !== ratio) continue;
        const safe = path.basename(img.file);
        if (!safe || safe !== img.file || !/^[A-Za-z0-9_.-]+$/.test(safe)) continue;
        const target = path.resolve(this.dataDir(), 'publish', workspaceId, safe);
        try {
          if (fs.existsSync(target) && fs.statSync(target).isFile() && fs.statSync(target).size > 0) return safe;
        } catch { /* 试下一张 */ }
      }
    }
    return null;
  }

  /** data/publish/<ws>/ 文件的匿名直链（发布、封面页共用） */
  mediaUrl(workspaceId: string, stored: string, origin?: string): string {
    const baseOrigin = this.resolveOrigin(origin);
    return `${baseOrigin}/api/publish/media/${this.signMedia(workspaceId, stored, 'publish')}`;
  }

  /** 同签名的相对路径（/api/publish/media/<token>），给同源页面直接当 img src 用 */
  mediaPath(workspaceId: string, stored: string): string {
    return `/api/publish/media/${this.signMedia(workspaceId, stored, 'publish')}`;
  }

  private buildCoverImage(
    workspaceId: string,
    kind: 'video' | 'article',
    platforms: string[],
    title: string,
    content: string,
    source: ResolvedSource,
    baseOrigin: string,
  ): { name: string; url: string; type: string; size: number } {
    const ratio = this.coverRatioFor(kind, platforms, source);
    if (kind === 'video') {
      const art = this.findCoverArtwork(workspaceId, title || source.title, ratio, content);
      if (art) {
        let size = 0;
        try { size = fs.statSync(path.resolve(this.dataDir(), 'publish', workspaceId, art)).size; } catch { size = 0; }
        if (size > 0) {
          return {
            name: 'cover.png',
            url: `${baseOrigin}/api/publish/media/${this.signMedia(workspaceId, art, 'publish')}`,
            type: 'image/png',
            size,
          };
        }
      }
    }
    const variant = kind === 'video' ? 'dark' as const : 'paper' as const;
    const subtitle = coverSubtitle(markdownToPlain(content), kind === 'video' ? 40 : 54, title);
    const input = { title: title || '封面', subtitle, ratio, variant };
    const stored = `cover_${coverHash(input)}.png`;
    const dir = path.resolve(this.dataDir(), 'publish', workspaceId);
    const target = path.join(dir, stored);
    try {
      fs.mkdirSync(dir, { recursive: true });
      let size = 0;
      try { size = fs.existsSync(target) ? fs.statSync(target).size : 0; } catch { size = 0; }
      if (size <= 0) {
        const rendered = renderCoverPng(input);
        fs.writeFileSync(target, rendered.png);
        size = rendered.png.length;
      }
      return {
        name: 'cover.png',
        url: `${baseOrigin}/api/publish/media/${this.signMedia(workspaceId, stored, 'publish')}`,
        type: 'image/png',
        size,
      };
    } catch (e: any) {
      this.logger.error(`cover render failed: ${e?.message ?? e}`);
      throw new InternalServerErrorException(`封面渲染失败：${e?.message ?? '未知错误'}`);
    }
  }

  /* ------------------------------------------------------------ xhs cards */

  /**
   * 小红书图卡 → PNG 落盘 + 签名直链（DynamicData.images 的 FileData 数组）。
   * - repurpose(xiaohongshu) 用产物里的文字卡（heading/text），主题 / 比例沿用产物；
   * - 其它 dynamic 来源（如稿件）只有选了小红书时才按标题 + 正文自动分卡，避免给微博等平台硬塞图。
   * 文件名由「文案 + 比例 + 主题 + 版式版本」哈希决定：重复发布 / 重试直接复用已渲染的 PNG。
   */
  private buildCardImages(
    workspaceId: string,
    source: ResolvedSource,
    platforms: string[],
    title: string,
    content: string,
    baseOrigin: string,
  ): Array<{ name: string; url: string; type: string; size: number }> {
    let cards: XhsCard[] = source.cards?.length ? source.cards : [];
    let ratio = source.card_ratio || '3:4';
    let theme = source.card_theme || 'classic_blue';
    if (!cards.length) {
      if (!platforms.includes('xiaohongshu')) return [];
      if (!content.trim() && !title.trim()) return [];
      cards = synthesizeCards(title, content);
      ratio = '3:4';
      theme = 'classic_blue';
    }
    if (!cards.length) return [];

    const dir = path.resolve(this.dataDir(), 'publish', workspaceId);
    const hash = cardSetHash(cards, ratio, theme);
    const names = cards.map((_, i) => `xhs_${hash}_${String(i + 1).padStart(2, '0')}.png`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const missing = names.some((n) => {
        const f = path.join(dir, n);
        try { return !fs.existsSync(f) || fs.statSync(f).size <= 0; } catch { return true; }
      });
      if (missing) {
        const rendered = renderXhsCards(cards, { ratio, theme });
        rendered.forEach((r, i) => {
          if (r.index !== i) return;
          fs.writeFileSync(path.join(dir, names[i]), r.png);
        });
      }
    } catch (e: any) {
      this.logger.error(`xhs cards render failed: ${e?.message ?? e}`);
      throw new InternalServerErrorException(`图卡渲染失败：${e?.message ?? '未知错误'}`);
    }

    return names.map((stored, i) => {
      let size = 0;
      try { size = fs.statSync(path.join(dir, stored)).size; } catch { size = 0; }
      return {
        name: `card-${String(i + 1).padStart(2, '0')}.png`,
        url: `${baseOrigin}/api/publish/media/${this.signMedia(workspaceId, stored, 'publish')}`,
        type: 'image/png',
        size,
      };
    });
  }

  /* ------------------------------------------------------------------ jobs */

  private resolveOrigin(origin?: string): string {
    const o = String(origin ?? '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/i.test(o)) return o;
    return `http://localhost:${runtimeConfigNumber('site.web_port', 3100)}`;
  }

  createJob(workspaceId: string, userId: string | undefined, origin: string | undefined, body: any) {
    // 服务端强制：浏览器一键发布插件未安装/未启用/授权关闭时不建发布任务（现读现判）
    if (userId) {
      const gate = checkPluginGate(this.db, 'user', userId, 'multipost-publisher', 'browser.publish_fill');
      if (!gate.ok) throw new ForbiddenException(gate.message);
    }
    const platforms: string[] = Array.isArray(body?.platforms)
      ? [...new Set<string>(body.platforms.map((x: any) => String(x ?? '')).filter(Boolean))]
      : [];
    if (!platforms.length) throw new BadRequestException('请至少选择一个发布平台');
    const mode: 'fill' | 'auto' = body?.mode === 'auto' ? 'auto' : 'fill';
    const pre = this.preflight(workspaceId, body);
    const failed = pre.platforms.filter((p) => p.blockers.length);
    if (failed.length) {
      throw new BadRequestException(
        `预检未通过：${failed.map((p) => `${p.label}（${p.blockers.map((b) => b.message).join('、')}）`).join('；')}`,
      );
    }

    const source = this.resolveSource(workspaceId, String(body?.source_type ?? ''), String(body?.source_id ?? ''));
    const overrides = normalizeOverrides(body?.overrides);
    const title = overrides.title ?? source.title;
    const content = overrides.content ?? source.content;
    const tags = overrides.tags ?? source.tags;
    if (!title && !content.trim()) throw new BadRequestException('标题与正文不能同时为空');
    if (source.content_kind !== 'video' && !content.trim()) throw new BadRequestException('正文不能为空');

    const baseOrigin = this.resolveOrigin(origin);
    let data: Record<string, any>;
    if (source.content_kind === 'video') {
      if (!source.video_name) throw new BadRequestException('成片文件缺失');
      const url = `${baseOrigin}/api/publish/media/${this.signMedia(workspaceId, source.video_name)}`;
      data = {
        title,
        content,
        tags,
        video: { name: source.video_name, url, type: contentTypeOf(source.video_name) },
        cover: this.buildCoverImage(workspaceId, 'video', platforms, title, content, source, baseOrigin),
      };
    } else if (source.content_kind === 'article') {
      data = {
        title,
        digest: markdownToPlain(content).replace(/\s+/g, ' ').slice(0, 100),
        markdownContent: content,
        htmlContent: source.html_content || markdownToHtml(content),
        tags,
        cover: this.buildCoverImage(workspaceId, 'article', platforms, title, content, source, baseOrigin),
      };
    } else {
      const images = this.buildCardImages(workspaceId, source, platforms, title, content, baseOrigin);
      data = { title, content, tags, images, videos: [] };
    }

    const syncData = {
      platforms: platforms.map((key) => ({ name: mpPlatformFor(key, source.content_kind)! })),
      isAutoPublish: mode === 'auto',
      data,
    };

    const id = `pj_${uid()}`;
    const ts = now();
    const items: any[] = pre.platforms.map((p) => {
      const def = PUBLISH_PLATFORM_MAP[p.platform];
      const acc = p.account!;
      return {
        id: `pji_${uid()}`, job_id: id, workspace_id: workspaceId,
        platform: p.platform, mp_platform: p.mp_platform ?? '', mp_account_key: def?.mpAccountKey ?? '',
        account_id: acc.account_id || '', account_verified: acc.detect_source === 'extension' && acc.account_id ? 1 : 0,
        status: 'pending', error: '', updated_at: ts,
      };
    });
    this.content.insertPublishJob({
      id, workspace_id: workspaceId,
      source_type: source.source_type, source_id: source.source_id,
      mode, payload: JSON.stringify(syncData), status: 'pending', error: '', retry_of: '',
      created_by: userId ?? null, created_at: ts, updated_at: ts,
    }, items);
    return { job: this.jobDetail(workspaceId, id), sync_data: syncData, media_ttl_minutes: MEDIA_TTL_MIN };
  }

  /**
   * 浏览器侧上报各平台状态。
   *
   * P0 只有 sent（扩展已接收）/ failed（扩展未接收）。
   * P1 支持逐平台回执：success（平台确认成功，可选 url）/ failed（带 reason）；也允许把已 sent 的项修正为 success/failed。
   *
   * job 汇总状态：
   * - pending：全部还没发
   * - sent：扩展已接收但还没有逐平台回执（等回执/扩展不支持回执）
   * - done：全部 success
   * - partial：部分 success，其余 failed / sent
   * - failed：全部 failed（扩展未接收或全部失败）
   */
  reportItems(workspaceId: string, jobId: string, body: any) {
    const job = this.content.getPublishJob(workspaceId, jobId);
    if (!job) throw new NotFoundException('发布记录不存在');
    const items: any[] = Array.isArray(body?.items) ? body.items : [];
    const ts = now();
    for (const it of items) {
      const itemId = String(it?.id ?? '');
      const status = it?.status === 'sent' || it?.status === 'success' || it?.status === 'failed'
        ? String(it.status) : '';
      if (!itemId || !status) continue;
      const err = status === 'failed' ? String(it?.error ?? '').slice(0, 500) : '';
      const patch: Record<string, any> = { status, error: err, updated_at: ts };
      if (it?.result && typeof it.result === 'object') {
        const payload: Record<string, any> = {};
        if (typeof it.result.url === 'string' && it.result.url) payload.url = it.result.url.slice(0, 1000);
        if (typeof it.result.at === 'string' && it.result.at) payload.at = it.result.at.slice(0, 40);
        if (Object.keys(payload).length) patch.result = JSON.stringify(payload);
      }
      this.content.updatePublishItem(workspaceId, jobId, itemId, patch);
    }
    const rows = this.content.publishItems(jobId, workspaceId) as PublishJobItemRow[];
    const count = (st: string) => rows.filter((r) => r.status === st).length;
    const total = rows.length;
    const success = count('success');
    const failed = rows.filter((r) => r.status === 'failed');
    const sent = count('sent');
    const pending = count('pending');
    let aggStatus = 'pending';
    if (total && pending === total) aggStatus = 'pending';
    else if (total && success === total) aggStatus = 'done';
    else if (total && failed.length === total) aggStatus = 'failed';
    else if (success > 0) aggStatus = 'partial';
    else if (sent > 0) aggStatus = 'sent';
    const error = failed.length
      ? failed.map((f) => `${PUBLISH_PLATFORM_MAP[f.platform]?.label ?? f.platform}：${f.error || '发送失败'}`).join('；').slice(0, 1000)
      : '';
    // P1：updatePublishJob 内部 writeJson→recomputeProgress，calcDistribute 认 done/partial+平台 success，
    // 故发布回执一落库，distribute 自动推进为 done；currentStage 随之落到 review（auto_live）。
    this.content.updatePublishJob(workspaceId, jobId, { status: aggStatus, error, updated_at: ts });
    return this.jobDetail(workspaceId, jobId);
  }

  /**
   * 单平台 / 部分平台重试：用旧任务的来源与上次提交的文案（title/content/tags）新建一条发布任务。
   * 不传 platforms 时默认重发「所有还没 success 的平台」。返回结构与 createJob 一致。
   */
  retryJob(workspaceId: string, userId: string | undefined, origin: string | undefined, jobId: string, body: any) {
    const job = this.content.getPublishJob(workspaceId, jobId);
    if (!job) throw new NotFoundException('发布记录不存在');
    const payload = safeParse(job.payload) ?? {};
    const data = payload.data ?? {};
    const items = this.content.publishItems(jobId, workspaceId) as PublishJobItemRow[];
    const requested: string[] = Array.isArray(body?.platforms)
      ? [...new Set<string>(body.platforms.map((x: any) => String(x ?? '')).filter(Boolean))]
      : [];
    let platforms: string[];
    if (requested.length) {
      const unknown = requested.filter((k) => !items.some((it) => it.platform === k));
      if (unknown.length) {
        throw new BadRequestException(`这些平台不在此发布记录里：${unknown.map((k) => PUBLISH_PLATFORM_MAP[k]?.label ?? k).join('、')}`);
      }
      platforms = requested;
    } else {
      platforms = items.filter((it) => it.status !== 'success').map((it) => it.platform);
    }
    if (!platforms.length) throw new BadRequestException('所有平台都已发布成功，无需重试');
    const overrides: Record<string, any> = {};
    if (typeof data.title === 'string') overrides.title = data.title;
    if (typeof data.content === 'string') overrides.content = data.content;
    else if (typeof data.markdownContent === 'string') overrides.content = data.markdownContent;
    if (Array.isArray(data.tags)) overrides.tags = data.tags;
    const mode = body?.mode === 'auto' ? 'auto' : body?.mode === 'fill' ? 'fill' : (job.mode === 'auto' ? 'auto' : 'fill');
    const created = this.createJob(workspaceId, userId, origin, {
      source_type: job.source_type,
      source_id: job.source_id,
      platforms,
      mode,
      overrides: body?.overrides && typeof body.overrides === 'object' ? body.overrides : overrides,
    });
    this.content.updatePublishJob(workspaceId, created.job.id, { retry_of: job.id });
    return { ...created, job: { ...created.job, retry_of: job.id }, retry_of: job.id };
  }

  /**
   * 把已绑定的发布账号一键登记到复盘（供「复盘」页导入作品数据）。
   * 只建 review_accounts 记录，不改绑定关系；handle 优先用发布检查时传入的 handle，
   * 否则依次回落 profile_url / account_id / nickname。已存在同平台同 handle 时直接返回原记录。
   */
  registerReviewAccount(workspaceId: string, accountRowId: string, body: any) {
    const row = this.db.get<PublishAccountRow>(
      'SELECT * FROM publish_accounts WHERE id = ? AND workspace_id = ?', accountRowId, workspaceId,
    );
    if (!row) throw new NotFoundException('账号绑定不存在');
    if (!hasReview(row.platform)) {
      throw new BadRequestException(`${PUBLISH_PLATFORM_MAP[row.platform]?.label ?? row.platform}暂不支持复盘数据导入`);
    }
    const handle = String(body?.handle ?? '').trim().slice(0, 200)
      || String(row.profile_url || '').trim()
      || String(row.account_id || '').trim()
      || String(row.nickname || '').trim();
    if (!handle) throw new BadRequestException('缺少可登记的账号标识（handle）');
    const existing = this.db.get<any>(
      'SELECT * FROM review_accounts WHERE workspace_id = ? AND platform = ? AND handle = ?',
      workspaceId, row.platform, handle,
    );
    if (existing) {
      return {
        ok: true, created: false,
        account: { id: existing.id, platform: existing.platform, handle: existing.handle, label: PUBLISH_PLATFORM_MAP[row.platform]?.label ?? row.platform },
      };
    }
    const saved: any = this.review.addAccount(workspaceId, { platform: row.platform, handle });
    return {
      ok: true, created: true,
      account: { id: saved.id, platform: row.platform, handle, label: PUBLISH_PLATFORM_MAP[row.platform]?.label ?? row.platform },
    };
  }

  private serializeJob(row: PublishJobRow, items: PublishJobItemRow[], includePayload: boolean) {
    const payload = safeParse(row.payload) ?? {};
    const data = payload.data ?? {};
    const kind: PublishContentKind = data.video
      ? 'video'
      : (data.markdownContent !== undefined || data.htmlContent !== undefined) ? 'article' : 'dynamic';
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      source_type: row.source_type,
      source_id: row.source_id,
      title: typeof data.title === 'string' ? data.title : '',
      content_kind: kind,
      content_kind_label: CONTENT_KIND_LABELS[kind],
      mode: row.mode,
      status: row.status,
      error: row.error,
      retry_of: row.retry_of || '',
      created_by: row.created_by,
      created_at: row.created_at,
      updated_at: row.updated_at,
      items: items.map((it) => ({
        id: it.id,
        platform: it.platform,
        label: PUBLISH_PLATFORM_MAP[it.platform]?.label ?? it.platform,
        mp_platform: it.mp_platform,
        mp_account_key: it.mp_account_key,
        account_id: it.account_id,
        account_verified: !!it.account_verified,
        status: it.status,
        error: it.error,
        result: safeParse(it.result) ?? null,
        updated_at: it.updated_at,
      })),
      ...(includePayload ? { payload } : {}),
    };
  }

  listJobs(workspaceId: string, limit = 30) {
    const rows = this.content.listPublishJobs(workspaceId, limit) as PublishJobRow[];
    return rows.map((r) => this.serializeJob(r, ((r as any).platforms ?? []) as PublishJobItemRow[], false));
  }

  jobDetail(workspaceId: string, jobId: string) {
    const row = this.content.getPublishJob(workspaceId, jobId) as PublishJobRow | undefined;
    if (!row) throw new NotFoundException('发布记录不存在');
    const items = ((row as any).platforms ?? []) as PublishJobItemRow[];
    return this.serializeJob(row, items, true);
  }

  /* ----------------------------------------------------------- media links */

  private dataDir() {
    return path.resolve(__dirname, '../../data');
  }

  private mediaDir(dir: MediaDir, workspaceId: string) {
    return path.resolve(this.dataDir(), dir, workspaceId);
  }

  private workspaceDir(workspaceId: string) {
    return this.mediaDir('production', workspaceId);
  }

  /**
   * 媒体直链签名：平台 inject 函数在平台页上下文里 fetch(file.url)，没有我们的 cookie，
   * 所以不能复用带 WorkspaceGuard 的成片路由；这里用 HMAC 签名 + 短有效期做匿名可读。
   */
  signMedia(workspaceId: string, name: string, dir: MediaDir = 'production'): string {
    const payload = { ws: workspaceId, dir, name, exp: Date.now() + MEDIA_TTL_MIN * 60_000 };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.currentMediaSecret()).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  resolveMedia(token: string): { file: string; contentType: string } {
    const raw = String(token ?? '');
    const idx = raw.lastIndexOf('.');
    if (idx <= 0 || idx === raw.length - 1) throw new NotFoundException('媒体链接无效');
    const body = raw.slice(0, idx);
    const sig = raw.slice(idx + 1);
    const expect = createHmac('sha256', this.currentMediaSecret()).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new NotFoundException('媒体链接无效');
    const payload = safeParse(Buffer.from(body, 'base64url').toString('utf8'));
    if (
      !payload || (payload.dir !== 'production' && payload.dir !== 'publish')
      || typeof payload.ws !== 'string' || typeof payload.name !== 'string' || typeof payload.exp !== 'number'
    ) {
      throw new NotFoundException('媒体链接无效');
    }
    if (Date.now() > payload.exp) throw new ForbiddenException('媒体链接已过期，请重新发起发布');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(payload.ws)) throw new NotFoundException('媒体链接无效');
    const safe = path.basename(payload.name);
    if (!safe || safe !== payload.name || !/^[A-Za-z0-9_.-]+$/.test(safe)) throw new NotFoundException('文件不存在');
    const root = this.mediaDir(payload.dir as MediaDir, payload.ws);
    const target = path.resolve(root, safe);
    if (!target.startsWith(root + path.sep)) throw new NotFoundException('文件不存在');
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new NotFoundException('文件不存在');
    return { file: target, contentType: contentTypeOf(safe) };
  }
}
