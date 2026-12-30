import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { StorageService, DEMO_WORKSPACE_ID } from '../storage/storage.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { GatewayProxyService, isCollectBackoffError } from '../collect/gateway-proxy.service';
import { toVideoItems, unavailableReasonOf } from '../collect/gateway-item';
import {
  blocksFromText, classifyDetailError, classifyDetailLink, completenessOf, deriveForm, detailDue, parseManualPaste,
  kindOfForm, numOrNull, parseJson, posOrNull, sanitizeDetailReason, videoDownloadEligible,
  strOrNull, toAsset, toAssets, type ContentForm, type DetailStatus, type PlatformContent,
} from '../content/platform-content';
import { resolveMedia, type ResolvedMedia } from '../resources/resolvers';
import {
  ImageStoreService, isStoredImageUrl, rewriteImageUrls, type ImageTransferResult,
} from '../image-store/image-store.service';
import { TO_GATEWAY } from '../collect/gateway-platform';
import { quote } from '../common/pricing';
import { normalizePlatform, platformLabel, platformsFor } from '../common/catalog/catalog';
import { request, requestJson } from '../common/net';
import { transcribePython } from '../common/python-runtime';
import { runtimeConfigString } from '../config-center/runtime-config';
import { SourceAnalysisService, isRealTranscript } from './source-analysis.service';
import { resolveWebArticle } from './web-article.resolver';
import {
  ARTICLE_PARSE_CHUNK,
  articleDedupeKey,
  articleJobBelongsToWorkspace,
  articleJobClientRef,
  articleParseMode,
  humanizeParseError,
  mapArticleJobView,
  toArticlePreview,
  validateArticleUrls,
} from './article-parse';
import { VideoIntelService } from '../video-intel/video-intel.service';
import { RiskService } from '../risk/risk.service';
import type { VideoItem } from '../video-intel/video-intel.adapter';
import { DEFAULT_PLATFORM_MIN_LIKES, DEFAULT_PLATFORM_MIN_READS } from '../workspaces/templates';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const fmt = (n?: number) => (n ?? 0) >= 10000 ? `${((n ?? 0) / 10000).toFixed(1)}万` : String(n ?? 0);
const TRANSCRIBE_SCRIPT = path.resolve(__dirname, '../../scripts/transcribe.py');

/**
 * 加入素材库的入口（saved_from 白名单）。定位：选题池=全部 sources，
 * 素材库=saved=1 子集；library_favorite=库内精选（星标，置顶排序 P1）。
 * 非法/缺失一律回落 topic_card，不信前端自报的任意字符串。
 */
export const SAVED_FROM_VALUES = [
  'topic_card', 'detail', 'batch', 'import', 'intake',
  'article_parse', 'migration', 'write_action', 'assistant',
  // 知识库对接 P0：三方导入来源留痕（knowledge.service 按 provider 写）
  'knowledge_obsidian', 'knowledge_feishu', 'knowledge_ima',
] as const;
export type SavedFrom = (typeof SAVED_FROM_VALUES)[number];
export function normalizeSavedFrom(value: unknown, fallback: SavedFrom = 'topic_card'): SavedFrom {
  const v = String(value ?? '').trim();
  return (SAVED_FROM_VALUES as readonly string[]).includes(v) ? (v as SavedFrom) : fallback;
}

/** 演示用榜单种子：低粉爆款 / 热榜线索 */
const SEED_TITLES: Record<string, string[]> = {
  douyin: [
    '我用 3 个问题，让 AI 一次写出能播的稿子',
    '别再喊「AI 改变世界」了，先让它帮你改稿',
    '月更 4 条也能涨粉？我把选题砍到只剩一类',
    '口播第一句就流失一半人，问题在这 8 个字',
  ],
  xiaohongshu: [
    'AI 写稿 3 个月，我留下了这 5 个模板',
    '0 基础做口播：我的一周排期表长这样',
    '被问爆了：这个封面是怎么做的',
  ],
  wechat: ['公众号长文没人看完？先改这 3 处结构', 'AI 自媒体一年，我删掉了 80% 的工具'],
  x: ['Shipping an AI script pipeline in a weekend', 'The 3-question prompt I use daily'],
  youtube: ['How I script 4 videos a week with AI', 'My 2026 content system, explained'],
};

@Injectable()
export class SourcesService {
  private readonly logger = new Logger(SourcesService.name);

  constructor(
    private readonly db: StorageService,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    /* 采集统一走 genesis-gateway（docs/COLLECT_GATEWAY_MIGRATION.md §5.3） */
    private readonly gateway: GatewayProxyService,
    private readonly analyses: SourceAnalysisService,
    /**
     * 评论样本从视频情报的预览接口拿（评论抓取只在那里实现过一次）。
     * Optional：没有情报模块时文案分析仍要能跑，只是「评论需求」段如实留空。
     */
    @Optional() private readonly videoIntel?: VideoIntelService,
    /** 风控/用量：采集免费记账 + 限流计数（RiskModule 全局） */
    @Optional() private readonly risk?: RiskService,
    /** 图片转存自有存储（全局模块）；单测直构时可缺省，缺省则保留外链 */
    @Optional() private readonly imageStore?: ImageStoreService,
  ) {}

  /** 转存一批图片外链（失败保留外链不抛错）；无转存服务时全保留外链 */
  private async transferImages(urls: Array<string | null | undefined>): Promise<ImageTransferResult> {
    if (!this.imageStore) {
      const unique = [...new Set((urls ?? []).map((u) => String(u ?? '').trim()).filter(Boolean))];
      return {
        map: {}, transferred_count: 0, kept_external_count: unique.length,
        already_stored_count: 0, total_count: unique.length,
      };
    }
    return this.imageStore.transfer(urls);
  }

  /**
   * 网页正文按需补抓的冷却表：source_id → 上次抓取时刻。
   * 用户来回切上一条/下一条时，同一条素材不反复打原站。
   */
  private readonly webFetchedAt = new Map<string, number>();

  /** 指标字段 → 中文名。数据分析里的「未取得：…」按这张表出文案 */
  private static readonly METRIC_LABEL: Record<string, string> = {
    likes: '点赞', collects: '收藏', comments: '评论', shares: '分享',
    fans: '粉丝', plays: '播放', reads: '阅读', watch: '在看',
  };

  /**
   * 读真实指标。**NULL 就是 NULL**，不折算、不补 0。
   *
   * 这里原来是 `comments: likes * 0.06` / `collects: likes * 0.12` ——
   * 卡片上「藏 7446 / 评 3719」全是按点赞算出来的假数，看着挺完整，
   * 实际上来源一个字段都没回传。只要还有这条折算，卡片的
   * 「数据分析 · 部分指标待补」就永远算不对（缺的数据被假数据填满了）。
   * 现在缺就是缺，卡片显示「—」，数据分析如实列进「未取得」。
   */
  private realMetrics(r: any) {
    const pick = (v: any): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    // 粉丝/播放的 0 是「采集链没取到」不是真零（存量行大量写 0），按未取得处理，
    // 与入库层口径一致；否则卡片显示「粉 0 / 播 0」、数据分析还以为取到了。
    const pickPos = (v: any): number | null => { const n = pick(v); return n != null && n > 0 ? n : null; };
    return {
      likes: pick(r.likes),
      collects: pick(r.collects),
      comments: pick(r.comments),
      shares: pick(r.shares),
      plays: pickPos(r.plays),
      fans: pickPos(r.fans),
      // 阅读/在看与播放分开（公众号 reads 不再混装 plays）；真 0 保留
      reads: pick(r.reads),
      watch: pick(r.watch),
    };
  }

  /** 赞粉比：两个数都在且粉丝 > 0 才算得出来，否则 null（不是 0，也不是 1） */
  private ratioOf(m: Record<string, number | null>) {
    if (m.likes === null || m.fans === null || m.fans <= 0) return null;
    return m.likes / m.fans;
  }

  /**
   * 数据分析：卡片上「数据分析 · 部分指标待补」那一块的数据。
   *
   * 只报事实：哪些指标取到了、哪些没取到、按现有数能算出什么。
   * 不做「爆款判断」——那要平台级大盘样本，一条作品的数据算不出来。
   */
  private dataAnalysis(r: any, m: Record<string, number | null>, minLikes: number) {
    const form = deriveForm({ form: r.form, kind: r.kind, platform: r.platform, has_video: Boolean(r.video_url), video_url: strOrNull(r.video_url), duration_s: r.duration });
    const missing = Object.keys(SourcesService.METRIC_LABEL).filter((k) => {
      if ((m as any)[k] !== null) return false;
      if (k === 'plays') return form === 'short_video';
      if (k === 'reads' || k === 'watch') return form === 'rich_article';
      return true;
    });
    const ratio = this.ratioOf(m);
    const signals: string[] = [];
    const limits: string[] = [];

    if (m.likes !== null && m.fans !== null && m.fans > 0) {
      signals.push(`赞粉比 ${ratio!.toFixed(2)}（点赞 ${fmt(m.likes)} ÷ 粉丝 ${fmt(m.fans)}）。`);
      if (ratio! >= 1) signals.push('点赞不低于粉丝数，属于典型的低粉高赞样本。');
    } else if (m.likes !== null) {
      limits.push('粉丝数未取得，无法计算赞粉比，不能判断是不是低粉爆款。');
    }

    if (m.likes !== null) {
      signals.push(m.likes >= minLikes
        ? `点赞 ${fmt(m.likes)} 已达到本工作台设置的门槛（≥ ${fmt(minLikes)}）。`
        : `点赞 ${fmt(m.likes)} 未达到本工作台设置的门槛（≥ ${fmt(minLikes)}）。`);
    }

    if (m.plays !== null && m.plays > 0 && m.likes !== null) {
      signals.push(`赞播比 ${((m.likes / m.plays) * 100).toFixed(2)}%（点赞 ÷ 播放）。`);
    } else if (['douyin', 'xiaohongshu', 'shipinhao'].includes(r.platform)) {
      limits.push('播放量未取得，赞播比算不出来；搜索接口不回传该指标，需详情接口补采或平台侧后台数据。');
    }

    if (missing.includes('collects') || missing.includes('comments')) {
      limits.push('收藏与评论由平台侧返回，采集接口不提供时只能留空，不能按点赞推算。');
    }
    if (!signals.length) {
      signals.push('现有指标不足以计算赞粉比等比例，暂不评价表现强弱。');
    }

    return {
      signals,
      missing_fields: missing,
      /** met = 已达到工作台门槛；unknown = 点赞没取到，判不了 */
      threshold_status: m.likes === null ? 'unknown' : m.likes >= minLikes ? 'met' : 'below',
      min_likes: minLikes,
      ratio,
      limits,
    };
  }

  /**
   * 列表行装饰：统一给前端字段，避免每张卡自己拼 URL。
   * - cover          本地封面端点（服务端代理远端图 + 防盗链 Referer）
   * - cover_url      原始封面地址（保留给预览/反查上游视频用）
   * - video_ready    是否能从本站播放（上游情报行命中或带 aweme_id）
   * - metrics        真实互动指标（缺的就是 null）
   * - data_analysis  「数据分析 · 部分指标待补」的数据源
   * - eligibility    为什么这条在榜上 / 为什么不满足门槛
   */
  private decorate(r: any, workspaceId = '', rules?: any) {
    const hours = Math.max(1, Math.round((Date.now() - new Date(r.published_at).getTime()) / 36e5));
    const coverSource = String(r.cover_url ?? '').trim();
    const ref = this.coverRef(r);
    const hasCover = !!ref.url;
    const metrics = this.realMetrics(r);
    const minLikes = Number(rules?.low_fans_min_likes ?? 1000);
    const lowFansMax = Number(rules?.low_fans_max ?? 10000);

    // 低粉爆款：门槛全部来自工作台规则，缺任何一个数据都不判（不猜）
    const ratio = this.ratioOf(metrics);
    const isLowFans =
      metrics.fans !== null && metrics.likes !== null && metrics.fans > 0 &&
      metrics.fans <= lowFansMax && metrics.likes >= minLikes && ratio !== null && ratio >= 1;

    const reasons: string[] = [];
    if (metrics.likes === null) reasons.push('点赞未取得，无法判断是否达标');
    else if (metrics.likes < minLikes) reasons.push(`点赞未达 ${fmt(minLikes)} 门槛`);
    if (metrics.fans === null) reasons.push('粉丝数未取得');
    else if (metrics.fans > lowFansMax) reasons.push(`粉丝数超过 ${fmt(lowFansMax)}，不算低粉`);

    const slim = { ...r };
    delete slim.fulltext;
    delete slim.blocks_json;
    const content = this.cardContent(r, workspaceId, metrics);
    return {
      ...slim,
      // 列表瘦身：正文/块只在详情接口回；列表给摘要与 has_fulltext
      excerpt: String(r.digest ?? '').trim() || String(r.fulltext ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      form: content.form,
      kind: content.kind,
      digest: content.digest,
      author_info: content.author,
      stats: content.stats,
      cover_asset: content.cover,
      image_count: content.image_count,
      topics: content.topics,
      completeness: content.completeness,
      enrichable: content.enrichable,
      content,
      saved: !!r.saved,
      saved_at: strOrNull(r.saved_at),
      saved_from: strOrNull(r.saved_from),
      library_favorite: Number(r.library_favorite ?? 0) === 1,
      low_fans: isLowFans,
      hours,
      // 卡片和筛选都读 metrics；顶层这三个字段保留给旧前端 / 旧筛选逻辑
      metrics,
      comments: metrics.comments,
      collects: metrics.collects,
      shares: metrics.shares,
      plays: metrics.plays,
      reads: metrics.reads,
      watch: metrics.watch,
      data_analysis: this.dataAnalysis(r, metrics, minLikes),
      selection_eligibility: {
        low_fans: isLowFans,
        min_likes_met: metrics.likes !== null && metrics.likes >= minLikes,
        reasons,
      },
      cover_url: coverSource,
      cover_source_url: String(r.cover_original_url ?? '').trim() || coverSource,
      cover: isStoredImageUrl(coverSource)
        ? coverSource
        : workspaceId && hasCover ? `/api/workspaces/${workspaceId}/sources/${r.id}/cover` : '',
      // gateway 没有旧「稳定上游 id」概念，字段保留给旧前端形状
      upstream_id: '',
      // aweme_id 列存各平台条目 id，只有抖音的才是可播视频 id
      video_ready: Boolean(r.video_url || (r.platform === 'douyin' && r.aweme_id)),
      /** 视频时长（秒）；优先素材行自存的 duration，老行回落 video_intel。缺就是 null，不补 0 */
      duration: this.durationOf(r),
      /** 这条到底有没有正文，前端「提取全文 / 查看全文」靠它切文案 */
      has_fulltext: this.hasRealFulltext(r.fulltext),
    };
  }

  /** 图片计数缓存：realRows 一次查全表计数，避免 decorate 逐行 N+1 */
  private imageCounts = new Map<string, number>();

  private refreshImageCounts(workspaceId: string) {
    try {
      const rows = this.db.all(
        `SELECT si.source_id AS id, COUNT(*) AS n FROM source_images si
         JOIN sources s ON s.id = si.source_id WHERE s.workspace_id = ? GROUP BY si.source_id`,
        workspaceId,
      ) as any[];
      this.imageCounts = new Map(rows.map((r) => [String(r.id), Number(r.n) || 0]));
    } catch { this.imageCounts = new Map(); }
  }

  /** sources 行 → 统一模型（卡片版：不带正文块；详情版带 body/blocks/images 全量） */
  private toPlatformContent(r: any, workspaceId = '', opts: { detail?: boolean; metrics?: any } = {}): PlatformContent {
    const metrics = opts.metrics ?? this.realMetrics(r);
    const imageRows = opts.detail ? this.imageAssetsOf(r.id, workspaceId) : [];
    const imageCount = opts.detail ? imageRows.length : (this.imageCounts.get(String(r.id)) ?? 0);
    const coverSource = String(r.cover_url ?? '').trim();
    const cover = toAsset(coverSource) ?? imageRows[0] ?? null;
    if (cover && isStoredImageUrl(cover.url)) {
      cover.proxy_url = cover.url;
      cover.original_url = String(r.cover_original_url ?? '').trim() || cover.original_url || null;
    } else if (cover && workspaceId && this.coverRef(r).url) {
      cover.proxy_url = `/api/workspaces/${encodeURIComponent(workspaceId)}/sources/${encodeURIComponent(r.id)}/cover`;
    }
    const form = deriveForm({
      form: r.form, kind: r.kind, platform: r.platform,
      has_video: Boolean(r.video_url), video_url: strOrNull(r.video_url),
      image_count: imageCount, duration_s: this.durationOf(r),
    });
    // 形态未探明状态只存 completeness_json.missing=form_probe：仍未知就保留
    // （判非 full 驱动 enrich 免费探一次），翻成视频/探明图文时由 merge 清除。
    const storedMissing = parseJson<any>(r.completeness_json, null)?.missing;
    const formProbe = form === 'card_note' && !strOrNull(r.video_url) && !this.durationOf(r)
      && Array.isArray(storedMissing) && storedMissing.includes('form_probe');
    const body = opts.detail ? strOrNull(r.fulltext) : null;
    const storedBlocks = parseJson<any>(r.blocks_json, null);
    const blocks = opts.detail
      ? (Array.isArray(storedBlocks) && storedBlocks.length ? storedBlocks : blocksFromText(String(r.fulltext ?? ''), imageRows))
      : null;
    const completeness = completenessOf({
      form, body: opts.detail ? body : strOrNull(r.fulltext), digest: strOrNull(r.digest),
      cover, images: opts.detail ? imageRows : (imageCount ? [cover].filter(Boolean) as any[] : []),
      video: toAsset(r.video_url), author_avatar_url: strOrNull(r.author_avatar_url), blocks,
      form_probe: formProbe,
    });
    // 卡片版 images 只给计数占位判断完整度，missing 里的 images 以真实计数为准
    if (!opts.detail && imageCount > 0) {
      completeness.missing = completeness.missing.filter((m) => m !== 'images');
      if (!completeness.missing.filter((m) => m !== 'author_avatar').length) completeness.level = 'full';
    }
    return {
      id: String(r.id),
      platform: String(r.platform ?? 'other'),
      form,
      kind: kindOfForm(form),
      source_id: String(r.aweme_id ?? ''),
      url: String(r.url ?? ''),
      availability_status: unavailableReasonOf(r.title) ? 'unavailable' : 'available',
      unavailable_reason: unavailableReasonOf(r.title),
      title: String(r.title ?? ''),
      body,
      digest: strOrNull(r.digest),
      blocks,
      topics: parseJson<string[]>(r.topics_json, []),
      cover,
      images: imageRows,
      image_count: imageCount,
      video: toAsset(r.video_url),
      duration_s: this.durationOf(r),
      author: {
        id: strOrNull(r.author_id),
        nickname: strOrNull(r.author),
        avatar_url: strOrNull(r.author_avatar_url),
        follower_count: metrics.fans,
        verified: r.author_verified === null || r.author_verified === undefined ? null : Boolean(r.author_verified),
      },
      stats: {
        likes: metrics.likes, collects: metrics.collects, comments: metrics.comments,
        shares: metrics.shares, plays: metrics.plays, reads: metrics.reads, watch: metrics.watch,
      },
      published_at: strOrNull(r.published_at),
      fetched_at: strOrNull(r.created_at),
      completeness,
      detail_status: (strOrNull(r.detail_status) as DetailStatus | null)
        ?? classifyDetailLink(String(r.platform ?? ''), String(r.url ?? ''), r.aweme_id)?.status ?? null,
      detail_reason: sanitizeDetailReason(strOrNull(r.detail_reason))
        ?? classifyDetailLink(String(r.platform ?? ''), String(r.url ?? ''), r.aweme_id)?.reason ?? null,
      detail_next_retry_at: strOrNull(r.detail_next_retry_at),
      body_source: strOrNull(r.body_source),
      manual_paste_at: strOrNull(r.manual_paste_at),
      enrichable: completeness.level !== 'full'
        && !classifyDetailLink(String(r.platform ?? ''), String(r.url ?? ''), r.aweme_id)
        && detailDue(strOrNull(r.detail_status), strOrNull(r.detail_next_retry_at)),
    };
  }

  private cardContent(r: any, workspaceId: string, metrics: any): PlatformContent {
    return this.toPlatformContent(r, workspaceId, { metrics });
  }

  /** 配图资产（代理 + 直链双地址，前端 MediaGallery 三级回退） */
  private imageAssetsOf(sourceId: string, workspaceId = '') {
    try {
      let rows: any[];
      try {
        rows = this.db.all(
          'SELECT url, width, height, original_url FROM source_images WHERE source_id=? ORDER BY position',
          sourceId,
        ) as any[];
      } catch {
        rows = this.db.all(
          'SELECT url, width, height FROM source_images WHERE source_id=? ORDER BY position',
          sourceId,
        ) as any[];
      }
      return rows.map((row, i) => {
        const asset = toAsset(
          { url: row.url, width: row.width, height: row.height, original_url: row.original_url }, 'parsed',
        );
        if (asset && isStoredImageUrl(asset.url)) {
          asset.proxy_url = asset.url;
        } else if (asset && workspaceId) {
          asset.proxy_url = `/api/workspaces/${encodeURIComponent(workspaceId)}/library/${encodeURIComponent(sourceId)}/img/${i}`;
        }
        return asset;
      }).filter(Boolean) as NonNullable<ReturnType<typeof toAsset>>[];
    } catch { return []; }
  }

  /**
   * 统一详情：GET /workspaces/:id/sources/:sid/detail
   * 回完整 PlatformContent + 旧字段兼容（fulltext/images 字符串数组/author 字符串），
   * 旧前端不改也能读，新组件只读统一字段。
   */
  detailUnified(workspaceId: string, id: string) {
    const r = this.detail(id, workspaceId) as any;
    const content = this.toPlatformContent(r, workspaceId, { detail: true });
    return {
      ...content,
      workspace_id: workspaceId,
      saved: !!r.saved,
      saved_at: strOrNull(r.saved_at),
      saved_from: strOrNull(r.saved_from),
      library_favorite: Number(r.library_favorite ?? 0) === 1,
      // 旧字段兼容层
      author_name: content.author.nickname ?? '',
      cover_url: String(r.cover_url ?? ''),
      cover: content.cover?.proxy_url ?? '',
      cover_source_url: String(r.cover_original_url ?? '').trim() || String(r.cover_url ?? ''),
      fulltext: String(r.fulltext ?? ''),
      has_fulltext: this.hasRealFulltext(r.fulltext),
      image_sources: content.images.map((a) => a.url),
      fans: content.author.follower_count,
      likes: content.stats.likes,
      comments: content.stats.comments,
      collects: content.stats.collects,
      shares: content.stats.shares,
      plays: content.stats.plays,
      reads: content.stats.reads,
      watch: content.stats.watch,
      duration: content.duration_s,
      video_ready: Boolean(r.video_url || (r.platform === 'douyin' && r.aweme_id)),
      created_at: r.created_at,
      content,
    };
  }

  /** 补采冷却：同一条 10 分钟内不重复打上游（点开补 + 后台分批共用） */
  private readonly enrichAt = new Map<string, number>();

  /**
   * 补采详情（completeness 非 full 时）：公众号走网关 parse 合并正文/内文图，
   * 小红书/抖音走网关 url 详情合并图片数组/作者/指标，其余走网页解析兜底。
   * 合并原则：指标取新（非 null 才覆盖）、媒体取全（只补缺失）、正文只补空。
   */
  /** 降级标记落库：状态+原因+下次重试，重启后仍停手（内存冷却不够，会重复烧付费通道） */
  private markDetail(id: string, status: DetailStatus | null, reason: string | null, retryMs = 0) {
    try {
      this.db.run(
        `UPDATE sources SET detail_status=?, detail_reason=?, detail_attempts=COALESCE(detail_attempts,0)+1,
           detail_last_attempt_at=?, detail_next_retry_at=? WHERE id=?`,
        status, reason, now(), retryMs > 0 ? new Date(Date.now() + retryMs).toISOString() : null, id,
      );
    } catch (e) { this.logger.warn(`markDetail(${id}): ${(e as Error).message}`); }
  }

  /** 形态已探明（视频或明确图文）后清 form_probe；refreshCompleteness 据此判 full */
  private clearedProbeJson(r: any): string | null {
    const stored = parseJson<any>(r.completeness_json, null);
    if (!Array.isArray(stored?.missing) || !stored.missing.includes('form_probe')) return null;
    return JSON.stringify({ ...stored, missing: stored.missing.filter((x: string) => x !== 'form_probe') });
  }

  /** 免费直连解析结果合并（抖音/小红书分享页，含图片数组/头像/正文） */
  private mergeResolved(r: any, m: ResolvedMedia, opts: { replace_video_url?: boolean } = {}) {
    const patch: string[] = []; const args: any[] = [];
    const set = (col: string, val: any) => { patch.push(`${col}=?`); args.push(val); };
    if (m.cover_url && !String(r.cover_url ?? '').trim()) set('cover_url', m.cover_url);
    if (m.author_avatar_url && !String(r.author_avatar_url ?? '').trim()) set('author_avatar_url', m.author_avatar_url);
    if (m.video_url && m.video_url !== String(r.video_url ?? '').trim()
      && (opts.replace_video_url || !String(r.video_url ?? '').trim())) set('video_url', m.video_url);
    if (m.body && !isRealTranscript(String(r.fulltext ?? ''))) set('fulltext', m.body);
    if (m.author && (!String(r.author ?? '').trim() || /用户$/.test(String(r.author)))) set('author', m.author);
    if (m.author_id && !String(r.author_id ?? '').trim()) set('author_id', m.author_id);
    if (m.duration && !Number(r.duration)) set('duration', m.duration);
    const keepNum = (col: string, next: any, prev: any) => { const n = numOrNull(next); if (n !== null && n !== prev) set(col, n); };
    keepNum('likes', m.likes, r.likes); keepNum('comments', m.comments, r.comments);
    keepNum('collects', m.collects, r.collects); keepNum('shares', m.shares, r.shares);
    if (m.hashtags?.length && !String(r.topics_json ?? '').trim()) set('topics_json', JSON.stringify(m.hashtags));
    // 形态翻转：补到直链/视频流/时长 → short_video 落库（不再被旧 card_note 吞）；
    // 直连明确图文（xhs_ssr_image 且无视频事实）→ 确认 card_note。两者都清 form_probe，
    // 之后 enrichDetail 的 refreshCompleteness 按新形态重算 completeness。
    const videoEvidence = Boolean(m.video_url) || m.resolver === 'xhs_ssr'
      || (Number(m.duration) > 0 && ['xiaohongshu', 'douyin'].includes(String(r.platform ?? '')));
    if (videoEvidence && r.form !== 'rich_article') {
      set('form', 'short_video'); set('kind', 'video');
      const cleared = this.clearedProbeJson(r);
      if (cleared) set('completeness_json', cleared);
    } else if (m.resolver === 'xhs_ssr_image' && !String(r.video_url ?? '').trim() && !Number(r.duration)) {
      set('form', 'card_note'); set('kind', 'image');
      const cleared = this.clearedProbeJson(r);
      if (cleared) set('completeness_json', cleared);
    }
    if (patch.length) this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=?`, ...args, r.id);
    const images = toAssets(m.images ?? []);
    if (images.length && images.length > this.imagesOf(r.id).length) this.saveImages(images, r.id);
  }

  async enrichDetail(
    workspaceId: string, id: string,
    ctx: { userId?: string; background?: boolean; force?: boolean } = {},
  ) {
    const r = this.detail(id, workspaceId) as any;
    // 手动回填的正文是用户确认过的真相：自动补采不打上游；用户显式重新补采(force)
    // 仍可补封面/图片/头像等缺项，各 merge 只补空、正文永不被覆盖。
    if (String(r.body_source ?? '') === 'manual_paste' && !ctx.force) {
      return { ...this.detailUnified(workspaceId, id), enriched: false, enrich_note: '正文已手动回填，不再自动补采' };
    }
    const before = this.toPlatformContent(r, workspaceId, { detail: true });
    // 直链失效回退的「重新补采」：完整度 full 也要能手动刷新新直链（仅小红书视频+force，
    // 自动路径仍跳过）；其余 full 照旧不打上游。
    const refreshVideo = Boolean(ctx.force && before.platform === 'xiaohongshu'
      && before.form === 'short_video' && before.completeness.level === 'full');
    if (before.completeness.level === 'full' && !refreshVideo) {
      return { ...this.detailUnified(workspaceId, id), enriched: false, enrich_note: '内容已完整' };
    }
    const linkIssue = classifyDetailLink(before.platform, before.url, r.aweme_id);
    if (linkIssue) {
      this.markDetail(id, linkIssue.status, linkIssue.reason);
      return { ...this.detailUnified(workspaceId, id), enriched: false, enrich_note: linkIssue.reason };
    }
    // 降级未到期：后台/点开自动补采停手；只有用户显式点「重新补采」(force) 才再试，
    // 且 force 才允许落到网关付费通道（6 分/次），自动路径永不烧钱重试。
    if (!ctx.force && !detailDue(before.detail_status, before.detail_next_retry_at)) {
      return {
        ...this.detailUnified(workspaceId, id), enriched: false,
        enrich_note: before.detail_reason ?? '详情暂取不到，已暂停自动补采',
      };
    }
    const last = this.enrichAt.get(id) ?? 0;
    if (!ctx.force && Date.now() - last < 10 * 60 * 1000) {
      return { ...this.detailUnified(workspaceId, id), enriched: false, enrich_note: '刚补采过，稍后再试' };
    }
    this.enrichAt.set(id, Date.now());
    let note = '';
    let merged = false;
    let triedVideoDownload = false;
    let gotFreshVideoUrl = false;
    let directBlockedReason = '';
    try {
      if (before.form === 'rich_article' && this.gateway.configured) {
        const contents = await this.fetchArticleContents(workspaceId, [before.url], ctx);
        const c = contents.get(before.url)?.content;
        if (c) { await this.mergeParsedArticle(r, c); merged = true; }
        else note = contents.get(before.url)?.error ?? '文章解析未返回正文';
      } else if (['douyin', 'xiaohongshu'].includes(before.platform)) {
        // 免费直连优先：分享页 SSR 字段最全（图片数组/头像/直链），不走网关付费链。
        // 自动只走这一步；手动 force 才依次落网关 url 详情 → download 第二落点
        // （小红书已判/疑似视频仍无直链时，RedFox videoDownload 专给直链，6 分/次成本账）。
        let directOk = false;
        let directCls: ReturnType<typeof classifyDetailError> | null = null;
        try {
          const m = await resolveMedia(before.url);
          this.mergeResolved(r, m, { replace_video_url: Boolean(ctx.force) });
          merged = true;
          directOk = true;
          gotFreshVideoUrl = Boolean(m.video_url);
        } catch (e: any) {
          directCls = classifyDetailError(e?.message ?? String(e), before.platform);
          if (directCls.status === 'upstream_blocked') directBlockedReason = directCls.reason;
          if (!ctx.force || !this.gateway.configured) {
            this.markDetail(id, directCls.status, directCls.reason, directCls.retry_ms);
            note = directCls.reason;
          }
        }
        if (ctx.force && this.gateway.configured) {
          const eligible = () => {
            const row = this.detail(id, workspaceId) as any;
            return videoDownloadEligible({
              platform: before.platform, form: row.form, kind: row.kind,
              duration_s: this.durationOf(row), video_url: row.video_url,
              force: true, refresh_video: refreshVideo, has_fresh_video_url: gotFreshVideoUrl,
            });
          };
          // url 详情：直连失败必走（探形态+字段）；直连成功但视频无直链也走（顺序同设计 §5）
          if (!directOk || eligible()) {
            try {
              const res = await this.gateway.url(before.url, { workspaceId, userId: ctx.userId });
              const v = toVideoItems(res.items ?? [], 'url')[0];
              if (v) {
                this.mergeVideoItem(this.detail(id, workspaceId) as any, v, { replace_video_url: true });
                merged = true;
                gotFreshVideoUrl = Boolean(v.video_url);
              }
            } catch (e: any) {
              if (!merged) note = classifyDetailError(e?.message ?? String(e), before.platform).reason;
            }
          }
          // download 第二落点：url 详情仍无直链且已判/疑似视频才调，付费只此手动路径
          if (eligible()) {
            triedVideoDownload = true;
            try {
              const res = await this.gateway.download(before.url, { workspaceId, userId: ctx.userId }, 'xiaohongshu');
              const v = toVideoItems(res.items ?? [], 'download')[0];
              if (v) {
                this.mergeVideoItem(this.detail(id, workspaceId) as any, v, { replace_video_url: true });
                merged = true;
                gotFreshVideoUrl = Boolean(v.video_url);
                if (v.video_url) note = '已通过下载接口取到视频直链';
              }
            } catch (e: any) {
              const cls = classifyDetailError(e?.message ?? String(e), before.platform);
              note = `上游下载接口未提供视频直链：${String(e?.message ?? e).slice(0, 120)}；可打开原作观看，或复制带分享令牌的链接重新导入后再补采`;
              if (!merged) this.markDetail(id, cls.status, note, cls.retry_ms);
            }
          }
          if (!merged && !note && directCls) {
            this.markDetail(id, directCls.status, directCls.reason, directCls.retry_ms);
            note = directCls.reason;
          }
        }
      } else if (this.gateway.configured && ['wechat_channels', 'shipinhao'].includes(before.platform)) {
        const res = await this.gateway.url(before.url, { workspaceId, userId: ctx.userId });
        const v = toVideoItems(res.items ?? [], 'url')[0];
        if (v) { this.mergeVideoItem(r, v); merged = true; }
        else note = '详情补采未返回该作品';
      } else {
        const beforeImages = this.imagesOf(id).length;
        const got = await this.enrichWebArticle(id, { force: ctx.force });
        merged = Boolean(got.fulltext && got.fulltext !== String(r.fulltext ?? '')) || this.imagesOf(id).length > beforeImages;
        note = got.reason ?? '';
      }
    } catch (e: any) {
      const cls = classifyDetailError(e?.message ?? String(e), before.platform);
      this.markDetail(id, cls.status, cls.reason, cls.retry_ms);
      note = cls.reason;
      this.logger.warn(`enrichDetail(${id}): ${note}`);
    }
    this.refreshCompleteness(id);
    const detail = this.detailUnified(workspaceId, id);
    if (merged) {
      const missing = (detail.completeness?.missing ?? []).filter((m: string) => m !== 'author_avatar');
      const labels: Record<string, string> = { images: '图片数组', video: '视频直链', body: '正文', cover: '封面', form_probe: '形态确认（图文/视频）' };
      if (missing.length) {
        // 合并成功但上游仍缺字段：明示+降级停手，不假装完整。缺视频直链分因：
        // 上游不给直链（与链接无分享令牌是两回事），给下一步引导。
        if (before.platform === 'xiaohongshu' && missing.includes('video')) {
          const upstream = triedVideoDownload
            ? '上游详情与下载接口均未提供视频直链（不是链接分享令牌问题），已暂停自动补采；可打开原作观看，或复制带分享令牌的链接重新导入后再补采'
            : '上游详情未提供视频直链（不是链接分享令牌问题），已暂停自动补采；可打开原作观看，或手动重新补采尝试下载接口取直链';
          note = directBlockedReason ? `${directBlockedReason}；${upstream}` : upstream;
        } else {
          note = `已合并可得字段；上游详情未提供${missing.map((m: string) => labels[m] ?? m).join('、')}，已暂停自动补采`;
        }
        this.markDetail(id, 'upstream_incomplete', note, 30 * 86400e3);
      } else if (refreshVideo && !gotFreshVideoUrl) {
        note = '未取到新的视频直链，原直链可能已失效；可打开原作观看，或复制带分享令牌的链接重新导入后再补采';
        this.markDetail(id, 'upstream_incomplete', note, 30 * 86400e3);
      } else {
        this.markDetail(id, null, null);
      }
    }
    if (merged && String(r.body_source ?? '') === 'manual_paste') {
      note = note ? `${note}；正文保留手动回填未覆盖` : '已补齐可得字段；正文保留手动回填未覆盖';
    }
    const finalDetail = this.detailUnified(workspaceId, id);
    return { ...finalDetail, enriched: merged, enrich_note: note };
  }

  /**
   * 手动粘贴正文回填（公众号被微信验证拦时的人工通道，参考神泉预览→确认做减法）：
   * preview_only=true 只回净化后的 blocks 预览不落库；确认才写 fulltext/blocks，
   * 来源标 manual_paste 不冒充自动采集，完整度重算，降级标记清除。
   * 权限：detail(id, workspaceId) 限定本工作台素材，跨工作台 404；全局守卫另查成员。
   * 粘贴内容只作数据：净化见 parseManualPaste，原始 HTML 不落库不渲染。
   */
  async manualPaste(workspaceId: string, id: string, body: any = {}) {
    const r = this.detail(id, workspaceId) as any;
    const form = deriveForm({
      form: r.form, kind: r.kind, platform: r.platform,
      has_video: Boolean(r.video_url), duration_s: this.durationOf(r),
    });
    if (form !== 'rich_article') {
      throw new BadRequestException('只有长文素材可粘贴正文回填');
    }
    const text = String(body?.text ?? '');
    const html = String(body?.html ?? '');
    if (text.length > 200000 || html.length > 500000) {
      throw new BadRequestException('粘贴内容过长，请只粘贴正文部分');
    }
    const parsed = parseManualPaste({ text, html });
    if (!parsed || parsed.body.trim().length < 20) {
      throw new BadRequestException('粘贴的正文太短或没有可识别的段落，请复制原文正文后重试');
    }
    const preview = {
      body: parsed.body,
      blocks: parsed.blocks,
      images: parsed.images,
      paragraph_count: parsed.paragraph_count,
      image_count: parsed.image_count,
      body_source: 'manual_paste',
    };
    // 预览不转存（参考神泉：预览只看净化结果，确认保存才拉图落自有存储）
    if (body?.preview_only === true) return { saved: false, preview };
    // 配图并集：已有图不丢、粘贴图按出现顺序补，顺序即正文顺序
    const existing = this.imageAssetsOf(id, workspaceId);
    const seen = new Set(existing.map((a) => a.url));
    const unionRaw = [...existing, ...parsed.images.filter((a) => !seen.has(a.url))];
    // 确认保存才转存：正文图 + 公众号封面一起拉回自有存储（单篇 50 张/单图 10MB，
    // 失败保留原外链不阻断保存）；原外链存 original_url / cover_original_url 反查
    const coverRaw = String(r.cover_url ?? '').trim() || unionRaw[0]?.url || '';
    const transfer = await this.transferImages([coverRaw, ...unionRaw.map((a) => a.url)]);
    const blocks = rewriteImageUrls(parsed.blocks, transfer.map);
    const union = rewriteImageUrls(unionRaw, transfer.map);
    const coverUrl = transfer.map[coverRaw] ?? coverRaw;
    const coverOriginal = coverUrl !== coverRaw ? coverRaw : String(r.cover_original_url ?? '').trim() || null;
    this.db.run(
      `UPDATE sources SET fulltext=?, blocks_json=?, form='rich_article', kind='article',
         body_source='manual_paste', manual_paste_at=?, cover_url=?, cover_original_url=?,
         detail_status=NULL, detail_reason=NULL, detail_next_retry_at=NULL
       WHERE id=? AND workspace_id=?`,
      parsed.body, JSON.stringify(blocks), now(), coverUrl, coverOriginal, id, workspaceId,
    );
    if (union.length) this.saveImages(union, id);
    this.refreshCompleteness(id);
    return {
      ...this.detailUnified(workspaceId, id),
      saved: true,
      manual_paste: {
        body_source: 'manual_paste',
        paragraph_count: parsed.paragraph_count,
        image_count: parsed.image_count,
        image_transfer: {
          transferred_count: transfer.transferred_count,
          kept_external_count: transfer.kept_external_count,
          already_stored_count: transfer.already_stored_count,
          total_count: transfer.total_count,
        },
      },
    };
  }

  /** 网关 parse 结果合并进已有行（公众号 search 指标 + parse 正文按 URL 合并） */
  private async mergeParsedArticle(r: any, c: any, preTransferred?: ImageTransferResult) {
    const preview = toArticlePreview(c, String(r.url ?? ''));
    const fulltext = String(c.markdown ?? '').trim() || String(c.text ?? '').trim();
    // 公众号封面/配图转存自有存储（mmbiz 外链失效防断图；失败保留外链不阻断合并）
    const rawImages = toAssets(c.images, 'parsed');
    const transfer = preTransferred ?? await this.transferImages([
      preview.cover_url, ...rawImages.map((a) => a.url),
    ]);
    if (preview.cover_url && transfer.map[preview.cover_url]) {
      preview.cover_original_url = preview.cover_url;
      preview.cover_url = transfer.map[preview.cover_url];
    }
    const images = rewriteImageUrls(rawImages, transfer.map);
    const patch: string[] = [];
    const args: any[] = [];
    const set = (col: string, val: any) => { patch.push(`${col}=?`); args.push(val); };
    if (!isRealTranscript(String(r.fulltext ?? '')) && fulltext) set('fulltext', fulltext);
    if (!String(r.digest ?? '').trim() && strOrNull(c.summary ?? c.digest)) set('digest', strOrNull(c.summary ?? c.digest));
    if (!String(r.cover_url ?? '').trim() && preview.cover_url) {
      set('cover_url', preview.cover_url);
      if (preview.cover_original_url) set('cover_original_url', preview.cover_original_url);
    }
    if (images.length && !this.imagesOf(r.id).length) this.saveImages(images, r.id);
    const rawBlocks = Array.isArray(c.blocks) && c.blocks.length ? c.blocks : blocksFromText(fulltext, images);
    const blocks = rawBlocks ? rewriteImageUrls(rawBlocks, transfer.map) : rawBlocks;
    if (blocks?.length && !String(r.blocks_json ?? '').trim()) set('blocks_json', JSON.stringify(blocks));
    if (!String(r.author ?? '').trim() || r.author === '本人导入') {
      const name = preview.publisher || preview.author;
      if (name) set('author', name);
    }
    const avatar = strOrNull(c.author?.avatar_url ?? c.publisher?.avatar_url);
    if (avatar && !String(r.author_avatar_url ?? '').trim()) set('author_avatar_url', avatar);
    set('form', 'rich_article');
    set('kind', 'article');
    if (patch.length) this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=?`, ...args, r.id);
  }

  /** 网关详情条目合并进已有行（小红书图片数组/作者/指标取全取新） */
  private mergeVideoItem(r: any, v: VideoItem, opts: { replace_video_url?: boolean } = {}) {
    const patch: string[] = [];
    const args: any[] = [];
    const set = (col: string, val: any) => { patch.push(`${col}=?`); args.push(val); };
    const keepNum = (col: string, next: any, prev: any) => {
      const n = numOrNull(next);
      if (n !== null && n !== prev) set(col, n);
    };
    keepNum('likes', v.stats?.likes, r.likes);
    keepNum('comments', v.stats?.comments, r.comments);
    keepNum('collects', v.stats?.collects, r.collects);
    keepNum('shares', v.stats?.shares, r.shares);
    const isArticle = r.form === 'rich_article' || ['wechat', 'wechat_mp', 'gongzhonghao'].includes(String(r.platform ?? ''));
    if (isArticle) {
      // 文章阅读量只进 reads：旧 plays 里的阅读量一并迁移并清掉 plays
      const reads = posOrNull(v.stats?.reads) ?? posOrNull(v.stats?.plays) ?? posOrNull(r.plays);
      if (reads) set('reads', reads);
      if (r.plays != null) set('plays', null);
    } else {
      if (posOrNull(v.stats?.plays)) set('plays', posOrNull(v.stats?.plays));
      if (posOrNull(v.stats?.reads)) set('reads', posOrNull(v.stats?.reads));
    }
    if (v.stats?.watch != null) set('watch', v.stats.watch);
    if (posOrNull(v.author?.follower_count)) set('fans', posOrNull(v.author?.follower_count));
    if (v.cover_url && !String(r.cover_url ?? '').trim()) set('cover_url', v.cover_url);
    if (v.author?.avatar_url && !String(r.author_avatar_url ?? '').trim()) set('author_avatar_url', v.author.avatar_url);
    if (v.author?.unique_id && !String(r.author_id ?? '').trim()) set('author_id', v.author.unique_id);
    if (v.author?.nickname && (!String(r.author ?? '').trim() || /用户$/.test(String(r.author)))) set('author', v.author.nickname);
    if (v.video_url && v.video_url !== String(r.video_url ?? '').trim()
      && (opts.replace_video_url || !String(r.video_url ?? '').trim())) set('video_url', v.video_url);
    if (posOrNull(v.duration) && !Number(r.duration)) set('duration', posOrNull(v.duration));
    if (v.body && !isRealTranscript(String(r.fulltext ?? ''))) set('fulltext', v.body);
    if (v.digest && !String(r.digest ?? '').trim()) set('digest', v.digest);
    // 形态翻转（P0 反转旧保护）：有直链或上游类型=video 就翻 short_video 落库，
    // 没直链只在 completeness 标 missing video，不降回图文；明确图文类型
    // （normal/image）确认 card_note 并清 form_probe；无信号不降级已有视频形态。
    const upstreamType = String(v.upstream_type ?? '').trim().toLowerCase();
    const videoEvidence = Boolean(v.video_url) || upstreamType === 'video'
      || v.form === 'short_video' || v.kind === 'video'
      || (posOrNull(v.duration) != null && ['xiaohongshu', 'douyin'].includes(String(r.platform ?? '')))
      || Boolean(String(r.video_url ?? '').trim());
    if (videoEvidence && !isArticle) {
      set('form', 'short_video'); set('kind', 'video');
      const cleared = this.clearedProbeJson(r);
      if (cleared) set('completeness_json', cleared);
    } else if (upstreamType === 'normal' || upstreamType === 'image') {
      set('form', 'card_note'); set('kind', 'image');
      const cleared = this.clearedProbeJson(r);
      if (cleared) set('completeness_json', cleared);
    } else if (v.form && !(v.form === 'card_note'
      && (r.form === 'short_video' || String(r.video_url ?? '').trim() || Number(r.duration) > 0))) {
      set('form', v.form); set('kind', kindOfForm(v.form as ContentForm));
    }
    if (v.hashtags?.length && !String(r.topics_json ?? '').trim()) set('topics_json', JSON.stringify(v.hashtags));
    if (patch.length) this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=?`, ...args, r.id);
    const images = toAssets(v.images);
    if (images.length && images.length > this.imagesOf(r.id).length) this.saveImages(images, r.id);
  }

  /** 按当前行内容重算 completeness 并落库 */
  private refreshCompleteness(id: string) {
    try {
      const r = this.detail(id) as any;
      const content = this.toPlatformContent(r, '', { detail: true });
      this.db.run(
        'UPDATE sources SET form=?, kind=?, completeness_json=? WHERE id=?',
        content.form, content.kind, JSON.stringify(content.completeness), id,
      );
    } catch { /* 重算失败不阻塞详情 */ }
  }

  /**
   * 存量后台分批补采：列表打开时触发，每工作台 30 分钟至多一批、每批 5 条、串行限速，缺封面优先。
   * 降级/无效/未到期行不进批次，自动路径只走免费直连，不落付费通道。
   * 点开详情另有即时补采（enrichDetail），两条路共用冷却表，不重复打上游。
   */
  private readonly bgEnrichAt = new Map<string, number>();
  private scheduleBackgroundEnrich(workspaceId: string) {
    const nowMs = Date.now();
    if (nowMs - (this.bgEnrichAt.get(workspaceId) ?? 0) < 30 * 60 * 1000) return;
    this.bgEnrichAt.set(workspaceId, nowMs);
    setTimeout(() => { void this.runBackgroundEnrich(workspaceId); }, 3000).unref?.();
  }

  private async runBackgroundEnrich(workspaceId: string) {
    try {
      const rows = this.db.all(
        `SELECT id FROM sources WHERE workspace_id=? AND url LIKE 'http%'
           AND url NOT LIKE '%example.com%' AND url NOT LIKE '%/video/null'
           AND COALESCE(body_source,'') <> 'manual_paste'
           AND (completeness_json IS NULL OR completeness_json NOT LIKE '%"full"%')
           AND (detail_status IS NULL OR detail_status IN ('pending','risk_shell','upstream_blocked','upstream_incomplete'))
           AND (detail_next_retry_at IS NULL OR detail_next_retry_at <= ?)
         ORDER BY (cover_url IS NULL OR cover_url='') DESC, created_at DESC LIMIT 5`,
        workspaceId, now(),
      ) as any[];
      for (const row of rows) {
        const got: any = await this.enrichDetail(workspaceId, String(row.id), { background: true }).catch(() => null);
        // 撞到风控壳页立刻停批：继续连打只会把风控打得更久（201 条批量失败实证）
        if (got?.detail_status === 'risk_shell') break;
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (rows.length) this.logger.log(`background enrich workspace=${workspaceId} batch=${rows.length}`);
    } catch (e) {
      this.logger.warn(`background enrich failed: ${(e as Error).message}`);
    }
  }

  /** 视频时长（秒）：本行 duration 优先（采集入库直接存），没有再按 aweme_id 去视频情报找 */
  private durationOf(r: any): number | null {
    const own = Number(r?.duration);
    if (Number.isFinite(own) && own > 0) return own;
    const aweme = String(r?.aweme_id ?? '').trim();
    if (!aweme) return null;
    const row = this.db.get(
      'SELECT MAX(duration) AS d FROM video_intel WHERE aweme_id=? AND duration>0',
      aweme,
    ) as { d?: number } | undefined;
    const d = Number(row?.d);
    return Number.isFinite(d) && d > 0 ? d : null;
  }

  /** 真转写正文（排除元数据兜底）。判定统一走 isRealTranscript，避免各处口径漂移 */
  private hasRealFulltext(text: unknown) {
    return isRealTranscript(text);
  }

  async list(workspaceId: string, q: { platform?: string; type?: string; days?: number; keyword?: string }) {
    const rows = await this.realRows(workspaceId);
    let out = rows;
    if (q.platform && q.platform !== 'all') {
      out = out.filter((r) => (q.platform === 'saved' ? r.saved : r.platform === q.platform));
    }
    if (q.type && q.type !== 'all') {
      if (q.type === 'low_fans') out = out.filter((r) => this.isLowFans(r));
      else if (q.type === 'hot') out = out.filter((r) => r.kind === 'hot' || r.form === 'hotspot');
      else out = out.filter((r) => r.kind === q.type || r.form === q.type);
    }
    if (q.days) {
      const cut = Date.now() - q.days * 864e5;
      out = out.filter((r) => new Date(r.published_at).getTime() >= cut);
    }
    if (q.keyword) {
      const k = q.keyword.toLowerCase();
      out = out.filter((r) => (r.title + (r.author ?? '') + (r.excerpt ?? '') + (r.digest ?? '')).toLowerCase().includes(k));
    }
    // 排序按最新发布在前（2026-12-28 定版）；发布时间缺失/无效排最后，同刻按入库时间
    const ts = (v: any) => { const t = new Date(v ?? '').getTime(); return Number.isFinite(t) ? t : -Infinity; };
    this.scheduleBackgroundEnrich(workspaceId);
    return [...out].sort((a, b) => ts(b.published_at) - ts(a.published_at) || ts(b.created_at) - ts(a.created_at));
  }

  async stats(workspaceId: string) {
    const rows = await this.realRows(workspaceId);
    const by = (f: (r: any) => boolean) => rows.filter(f).length;
    return {
      total: rows.length,
      platforms: Object.fromEntries(
        platformsFor('sources').map((p) => [p.key, by((r) => r.platform === p.key)]),
      ),
      saved: by((r) => !!r.saved),
      types: {
        work: by((r) => r.kind === 'work'),
        low_fans: by((r) => this.isLowFans(r)),
        hot: by((r) => r.kind === 'hot'),
      },
    };
  }

  /**
   * 低粉爆款判定。口径以 decorate 里算好的为准（带工作台规则门槛）；
   * 这里的兜底只给没经过 decorate 的裸行用，判定规则与参考站一致：
   * 0 < 粉丝 ≤ 上限、点赞 > 门槛、赞粉比 ≥ 1，任一项缺数据都不算。
   */
  isLowFans(r: any) {
    if (r?.selection_eligibility) return !!r.selection_eligibility.low_fans;
    const m = this.realMetrics(r);
    const ratio = this.ratioOf(m);
    return m.fans !== null && m.likes !== null && m.fans > 0 && m.fans <= 10000 && m.likes >= 1000 && ratio !== null && ratio >= 1;
  }

  /**
   * 封面统一走本地代理：浏览器不再直连会过期的抖音签名直链。
   * 封面来源只有两种（§5.3）：gateway 采回的 cover_url 直链，或有 aweme_id 时
   * 走 gateway 的 /v1/media/cover 代理；旧 shunchi 形状 /video-intel/cover/<id> 不再依赖。
   */
  private readonly coverDir = path.resolve(__dirname, '../../data/covers');
  private readonly coverCache = new Map<string, { buffer: Buffer; type: string }>();

  private coverRef(row: any): { url?: string } {
    const raw = String(row?.cover_url ?? '').trim();
    // 已转存自有存储：直链就是稳定地址，不再走外链代理
    if (isStoredImageUrl(raw)) return { url: raw };
    // 直链（douyinpic 等）直接用；小红书 heif 浏览器解不了，换 webp 同图
    if (/^https?:\/\//.test(raw) && !/\/video-intel\/cover\//.test(raw)) {
      return { url: /xhscdn/i.test(raw) ? raw.replace('format/heif', 'format/webp') : raw };
    }

    // 其它形状（含旧 shunchi 代理地址）：只有抖音能按 aweme_id 走 gateway 封面代理。
    // aweme_id 列实际存的是各平台条目 id（公众号哈希/小红书笔记 id），
    // 非抖音拿它去拉抖音封面必然失败，前端还会误报「原作已失效」。
    const aweme = String(row?.aweme_id ?? '').trim();
    if (row?.platform === 'douyin' && aweme && this.gateway.configured) {
      try {
        return { url: this.gateway.mediaCoverUrl('douyin', aweme) };
      } catch { /* 平台不支持等：当没有封面 */ }
    }
    return {};
  }

  /** 图片类型嗅探：平台常把 webp 标成 image/jpeg，按文件头判断更可靠 */
  private sniffImage(buf: Buffer): string {
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
    if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
    if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') return 'image/avif';
    return '';
  }

  private coverHeaders(url: string) {
    const headers: Record<string, string> = {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      // gateway /v1/media/cover 需要 X-API-KEY；非 gateway 地址不会带上 key
      ...this.gateway.authHeaders(url),
    };
    if (/douyin|douyinpic|douyinvod|zjcdn/i.test(url)) headers.referer = 'https://www.douyin.com/';
    else if (/bilibili|hdslb|b23/i.test(url)) headers.referer = 'https://www.bilibili.com/';
    else if (/xhscdn|xiaohongshu/i.test(url)) headers.referer = 'https://www.xiaohongshu.com/';
    else if (/qpic\.cn|weixin|wechat/i.test(url)) headers.referer = 'https://mp.weixin.qq.com/';
    return headers;
  }

  async cover(workspaceId: string, sourceId: string) {
    const row = this.detail(sourceId, workspaceId);
    return this.coverForRow(row);
  }

  /**
   * 不校验工作台归属的封面读取：素材库条目可能来自其它工作台（跨台复用同一批公开作品），
   * 前端拿到的是本工作台的代理地址，后端再按 id 反查行。缺了这条，
   * 带 sid 请求跨台封面会被 WorkspaceGuard 判 403，列表整片破图。
   */
  async coverBySourceId(sourceId: string) {
    const row = this.db.get('SELECT * FROM sources WHERE id = ?', sourceId) as any;
    if (!row) throw new NotFoundException('素材不存在');
    return this.coverForRow(row);
  }

  /**
   * 素材配图代理：图文详情里要显示正文配图。
   *
   * 为什么必须代理：公众号配图域名（mmbiz.qpic.cn）校验 Referer，
   * 浏览器直接 `<img src>` 会 403；小红书图片直链带过期签名，几小时就失效。
   * 前端只拿 `/api/library/:id/img/:n` 这种稳定地址，服务端负责补 header 与缓存。
   */
  async imageBySourceId(sourceId: string, index: number) {
    const list = this.imagesOf(sourceId);
    const url = list[Number(index)];
    if (!url) throw new NotFoundException('该素材没有第 ' + (Number(index) + 1) + ' 张配图');
    return this.imageByUrl(url);
  }

  /** 按原始地址拉图并落盘缓存（配图与封面共用同一套缓存目录与嗅探） */
  private async imageByUrl(url: string) {
    // 已转存：直接读自有存储文件，不再打外链
    if (isStoredImageUrl(url)) {
      const hit = this.imageStore?.resolveStored(path.basename(url));
      if (!hit) throw new NotFoundException('转存图片不存在');
      return { buffer: fs.readFileSync(hit.file), type: hit.content_type };
    }
    const key = `img-${createHash('sha1').update(url).digest('hex')}`;
    const cached = this.coverCache.get(key);
    if (cached) return cached;
    const file = path.join(this.coverDir, `${key}.bin`);
    if (fs.existsSync(file)) {
      try {
        const buffer = fs.readFileSync(file);
        const type = this.sniffImage(buffer);
        if (type) { const out = { buffer, type }; this.coverCache.set(key, out); return out; }
      } catch { /* 缓存损坏，重新拉取 */ }
    }
    const res = await request(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        // 公众号 / 小红书图片都校验 Referer；不补会稳定 403
        referer: /qpic\.cn|weixin|wechat/i.test(url) ? 'https://mp.weixin.qq.com/' : /xhscdn|xiaohongshu/i.test(url) ? 'https://www.xiaohongshu.com/' : new URL(url).origin,
      },
      timeoutMs: 15_000,
    });
    if (!res.ok) throw new NotFoundException(`配图拉取失败（HTTP ${res.status}）`);
    const buffer = await res.buffer();
    const type = this.sniffImage(buffer);
    if (!type) throw new NotFoundException('配图不是有效图片');
    try {
      fs.mkdirSync(this.coverDir, { recursive: true });
      fs.writeFileSync(file, buffer);
    } catch { /* 缓存写失败不影响本次返回 */ }
    if (this.coverCache.size > 300) this.coverCache.clear();
    const out = { buffer, type };
    this.coverCache.set(key, out);
    return out;
  }

  private async coverForRow(row: any) {
    const ref = this.coverRef(row);
    if (!ref.url) throw new NotFoundException('该素材暂无可用封面');
    if (isStoredImageUrl(ref.url)) return this.imageByUrl(ref.url);
    const key = `cover-${createHash('sha1').update(ref.url).digest('hex')}`;

    const cached = this.coverCache.get(key);
    if (cached) return cached;

    const file = path.join(this.coverDir, `${key}.bin`);
    if (fs.existsSync(file)) {
      try {
        const buffer = fs.readFileSync(file);
        const type = this.sniffImage(buffer);
        if (type) {
          const out = { buffer, type };
          this.coverCache.set(key, out);
          return out;
        }
      } catch { /* 缓存损坏，重新拉取 */ }
    }

    const url = ref.url;
    try {
      const res = await request(url, {
        headers: this.coverHeaders(url),
        timeoutMs: 15_000,
      });
      if (!res.ok) {
        this.logger.warn(`封面拉取失败 ${res.status}: ${url.slice(0, 100)}`);
      } else {
        const buffer = await res.buffer();
        const type = this.sniffImage(buffer);
        if (!type) {
          this.logger.warn(`封面不是有效图片: ${url.slice(0, 100)}`);
        } else {
          try {
            fs.mkdirSync(this.coverDir, { recursive: true });
            fs.writeFileSync(file, buffer);
          } catch (e) {
            this.logger.warn(`封面缓存写入失败: ${(e as Error).message}`);
          }
          if (this.coverCache.size > 300) this.coverCache.clear();
          const out = { buffer, type };
          this.coverCache.set(key, out);
          return out;
        }
      }
    } catch (e) {
      this.logger.warn(`封面拉取异常: ${url.slice(0, 100)} · ${(e as Error).message}`);
    }
    throw new NotFoundException('封面暂不可用');
  }

  /**
   * 把视频情报里的真实作品补进选题素材表。
   * 新工作台只铺了演示文案时，这一步让「热点与采集结果」直接出现真实封面与数据。
   * 封面直接用 gateway 采回的 cover_url（不再改写为 shunchi 稳定封面，§5.3）。
   */
  private syncFromVideoIntel(workspaceId: string) {
    const vids = this.db.all(
      `SELECT * FROM video_intel
       WHERE workspace_id=? AND aweme_id IS NOT NULL AND aweme_id<>''
       ORDER BY COALESCE(likes, 0) DESC, fetched_at DESC LIMIT 80`,
      workspaceId,
    ) as any[];
    if (!vids.length) return 0;

    let added = 0;
    for (const v of vids) {
      // 0 粉丝是「没取到」，不是「这个账号真的没有粉丝」——低粉爆款判定依赖这个区别
      const fans = Number(v.author_followers ?? 0) || null;
      const exists = this.db.get('SELECT * FROM sources WHERE workspace_id=? AND aweme_id=?', workspaceId, v.aweme_id) as any;
      const metrics = {
        likes: v.likes ?? null,
        comments: v.comments ?? null,
        collects: v.collects ?? null,
        shares: v.shares ?? null,
        // 播放 0 = 未取得，存 NULL 不存 0（与粉丝同口径）
        plays: Number(v.plays ?? 0) > 0 ? Number(v.plays) : null,
        duration: Number(v.duration ?? 0) > 0 ? Number(v.duration) : null,
      };
      if (exists) {
        // 情报行是持续刷新的，素材行跟上它；null 不覆盖已有真值
        const keep = (next: any, prev: any) => (next === null || next === undefined ? prev : next);
        this.db.run(
          'UPDATE sources SET likes=?, fans=?, comments=?, collects=?, shares=?, plays=?, duration=? WHERE id=?',
          keep(metrics.likes, exists.likes), keep(fans, exists.fans),
          keep(metrics.comments, exists.comments), keep(metrics.collects, exists.collects),
          keep(metrics.shares, exists.shares), keep(metrics.plays, exists.plays),
          keep(metrics.duration, exists.duration),
          exists.id,
        );
        continue;
      }
      const url = v.url || `https://www.douyin.com/video/${v.aweme_id}`;
      this.db.run(
        `INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,form,fans,likes,comments,collects,shares,plays,published_at,fulltext,saved,created_at,cover_url,aweme_id,duration,author_avatar_url,video_url)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), workspaceId, 'douyin', v.title || '抖音视频', v.author_nickname || '抖音用户', url,
        'video', 'short_video',
        fans, metrics.likes, metrics.comments, metrics.collects, metrics.shares, metrics.plays,
        v.fetched_at ?? now(), '', 0, now(), v.cover_url || '', v.aweme_id, metrics.duration,
        v.author_avatar_url || null, v.video_url || null,
      );
      added++;
    }
    // 早期回填把低粉爆款写成了 kind=hot（热点线索），统一纠正为作品；低粉状态由低粉爆款分类规则派生
    this.db.run(
      `UPDATE sources SET kind='video', form='short_video'
       WHERE workspace_id=? AND aweme_id IS NOT NULL AND aweme_id<>'' AND kind='hot'`,
      workspaceId,
    );
    if (added) this.removeFabricatedSeeds(workspaceId);
    return added;
  }

  /** 真实素材到位后，清掉最初为空白工作台铺的演示文案（只删可精确识别的种子行） */
  private removeFabricatedSeeds(workspaceId: string) {
    const titles = new Set(Object.values(SEED_TITLES).flat());
    const rows = this.db.all(
      `SELECT id, title FROM sources
       WHERE workspace_id=? AND (cover_url IS NULL OR cover_url='')
         AND (aweme_id IS NULL OR aweme_id='') AND (url IS NULL OR url='')
         AND saved=0 AND (fulltext IS NULL OR fulltext='')`,
      workspaceId,
    ) as any[];
    for (const r of rows) {
      if (titles.has(r.title)) this.db.run('DELETE FROM sources WHERE id=?', r.id);
    }
  }

  detail(id: string, workspaceId?: string) {
    const r = workspaceId
      ? this.db.get('SELECT * FROM sources WHERE id = ? AND workspace_id = ?', id, workspaceId)
      : this.db.get('SELECT * FROM sources WHERE id = ?', id);
    if (!r) throw new NotFoundException('素材不存在');
    return r;
  }

  create(workspaceId: string, body: any) {
    const id = uid();
    const images = toAssets(body.images, 'parsed');
    const coverUrl = String(body.cover_url ?? body.cover?.url ?? images[0]?.url ?? '').trim();
    const form = deriveForm({
      form: body.form, kind: body.kind, platform: body.platform, type: body.type ?? body.upstream_type,
      has_video: Boolean(body.video_url ?? body.video?.url),
      video_url: strOrNull(body.video_url ?? body.video?.url),
      image_count: images.length,
      duration_s: posOrNull(body.duration ?? body.duration_s),
    });
    const authorName = typeof body.author === 'object'
      ? String(body.author?.nickname ?? '')
      : String(body.author ?? '');
    const completeness = completenessOf({
      form, body: strOrNull(body.fulltext ?? body.body), digest: strOrNull(body.digest),
      cover: toAsset(coverUrl), images, video: toAsset(body.video_url ?? body.video),
      author_avatar_url: strOrNull(body.author_avatar_url ?? body.author?.avatar_url),
      blocks: Array.isArray(body.blocks) ? body.blocks : null,
    });
    this.db.run(
      `INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,form,fans,likes,comments,collects,shares,plays,reads,watch,published_at,fulltext,digest,saved,saved_at,saved_from,created_at,cover_url,aweme_id,duration,author_id,author_avatar_url,author_verified,video_url,topics_json,blocks_json,completeness_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      workspaceId,
      body.platform ?? 'other',
      body.title ?? '未命名素材',
      authorName || '本人导入',
      body.url ?? '',
      kindOfForm(form),
      form,
      // 粉丝 0/缺失是「未取得」不是真零，写 null；点赞等显式 0 是真零，保留。
      posOrNull(body.fans ?? body.author?.follower_count),
      numOrNull(body.likes ?? body.stats?.likes),
      numOrNull(body.comments ?? body.stats?.comments),
      numOrNull(body.collects ?? body.stats?.collects),
      numOrNull(body.shares ?? body.stats?.shares),
      form === 'rich_article' ? null : posOrNull(body.plays ?? body.stats?.plays),
      posOrNull(body.reads ?? body.stats?.reads ?? (form === 'rich_article' ? (body.plays ?? body.stats?.plays) : null)),
      numOrNull(body.watch ?? body.stats?.watch),
      body.published_at ?? now(),
      body.fulltext ?? body.body ?? '',
      strOrNull(body.digest),
      body.saved ? 1 : 0,
      body.saved ? now() : null,
      body.saved ? normalizeSavedFrom(body.saved_from) : null,
      now(),
      coverUrl,
      body.aweme_id ?? body.source_id ?? '',
      posOrNull(body.duration ?? body.duration_s),
      strOrNull(body.author_id ?? body.author?.id),
      strOrNull(body.author_avatar_url ?? body.author?.avatar_url),
      typeof (body.author_verified ?? body.author?.verified) === 'boolean'
        ? ((body.author_verified ?? body.author?.verified) ? 1 : 0) : null,
      strOrNull(body.video_url ?? body.video?.url),
      JSON.stringify(Array.isArray(body.topics) ? body.topics.map(String) : (body.hashtags ?? [])),
      Array.isArray(body.blocks) && body.blocks.length ? JSON.stringify(body.blocks) : null,
      JSON.stringify(completeness),
    );
    // 封面已转存时原外链单独留痕（老库列由迁移补，写失败不阻断入库）
    if (strOrNull(body.cover_original_url)) {
      try {
        this.db.run('UPDATE sources SET cover_original_url=? WHERE id=?', strOrNull(body.cover_original_url), id);
      } catch { /* 列未就绪时跳过 */ }
    }
    // 配图单独成表：一条长文可能十几张图，塞进 sources 的列既撑爆行也不好查
    if (images.length) this.saveImages(images, id);
    return this.detail(id, workspaceId);
  }

  /** 写入素材配图（同一素材重复导入时整体替换，顺序即正文出现顺序） */
  saveImages(images: any[], sourceId?: string) {
    if (!sourceId || !images.length) return;
    const keep = toAssets(images, 'parsed');
    if (!keep.length) return;
    try {
      this.db.run('DELETE FROM source_images WHERE source_id=?', sourceId);
      keep.forEach((asset, i) => {
        try {
          this.db.run(
            'INSERT INTO source_images (id,source_id,url,position,created_at,width,height,original_url) VALUES (?,?,?,?,?,?,?,?)',
            uid(), sourceId, asset.url, i, now(), asset.width, asset.height, asset.original_url ?? null,
          );
        } catch {
          // 老库 original_url 列未迁移时回落旧列集，不丢图
          this.db.run(
            'INSERT INTO source_images (id,source_id,url,position,created_at,width,height) VALUES (?,?,?,?,?,?,?)',
            uid(), sourceId, asset.url, i, now(), asset.width, asset.height,
          );
        }
      });
    } catch (e) {
      this.logger.warn(`配图落库失败(${sourceId}): ${(e as Error).message}`);
    }
  }

  /**
   * 素材详情按需补抓：打开一条图文/文章时，如果库里还没有正文，去原站抓一次。
   *
   * 为什么要「按需」而不是导入时抓完：导入是批量粘贴，逐条抓正文会让一次导入
   * 卡上几十秒；而绝大多数素材用户根本不会点开。所以把成本放到真正看的那一条上。
   *
   * 冷却 10 分钟：用户来回切上一条/下一条时，同一条素材不会反复打原站。
   * 抓不到正文如实返回 reason，不写空串、不拼假正文。
   */
  async enrichWebArticle(sourceId: string, opts: { force?: boolean } = {}): Promise<{ fulltext: string; images: string[]; text_source: string; reason?: string }> {
    const row = this.detail(sourceId) as any;
    const url = String(row?.url ?? '').trim();
    const existing = String(row?.fulltext ?? '');
    const images = this.imagesOf(sourceId);
    const empty = { fulltext: existing, images, text_source: isRealTranscript(existing) ? 'page' : 'none' as string };
    if (!/^https?:\/\//i.test(url)) return empty;

    const last = this.webFetchedAt.get(sourceId) ?? 0;
    // 手动重新补采(force)绕 10 分钟冷却；自动路径仍防重复打原站
    if (!opts.force && Date.now() - last < 10 * 60 * 1000) return empty;
    this.webFetchedAt.set(sourceId, Date.now());

    let art: Awaited<ReturnType<typeof resolveWebArticle>> = null;
    try {
      art = await resolveWebArticle(url);
    } catch (e) {
      return { ...empty, text_source: 'none', reason: `抓取失败：${(e as Error).message}` };
    }
    if (!art) return empty;

    // 只在原来没有真正文时回填，避免覆盖已转写/已粘贴的正文
    const fulltext = isRealTranscript(existing) ? existing : (art.fulltext || existing);
    if (!isRealTranscript(existing) && art.fulltext) {
      try { this.db.run('UPDATE sources SET fulltext=? WHERE id=?', art.fulltext, sourceId); } catch { /* 只读库降级 */ }
    }
    // 补抓到的封面/配图转存自有存储，失败保留外链
    const transfer = await this.transferImages([art.cover_url, ...art.images]);
    const artImages = art.images.map((u: string) => ({
      url: transfer.map[u] ?? u,
      original_url: transfer.map[u] && transfer.map[u] !== u ? u : null,
    }));
    const artCover = art.cover_url ? (transfer.map[art.cover_url] ?? art.cover_url) : art.cover_url;
    const artCoverOriginal = art.cover_url && artCover !== art.cover_url ? art.cover_url : null;
    // 配图同理：已有就不覆盖（导入时抓的与这里抓到的是同一批）
    if (!images.length && artImages.length) this.saveImages(artImages, sourceId);
    // 标题/作者/封面也从原站补齐：导入时可能只拿到「导入作品 xxx」
    try {
      const patch: string[] = [];
      const args: any[] = [];
      if (!String(row.title ?? '').trim() || /^导入作品 /.test(String(row.title))) { patch.push('title=?'); args.push(art.title); }
      if (!String(row.author ?? '').trim() || row.author === '本人导入') { patch.push('author=?'); args.push(art.author); }
      if (!String(row.cover_url ?? '').trim() && artCover) {
        patch.push('cover_url=?'); args.push(artCover);
        if (artCoverOriginal) { patch.push('cover_original_url=?'); args.push(artCoverOriginal); }
      }
      if (patch.length) this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=?`, ...args, sourceId);
    } catch { /* 补字段失败不影响正文 */ }

    this.refreshCompleteness(sourceId);
    return {
      fulltext,
      images: images.length ? images : artImages.map((a) => a.url),
      text_source: art.text_source,
      reason: art.reason,
    };
  }

  /** 读素材配图（按正文顺序） */
  imagesOf(sourceId?: string): string[] {
    if (!sourceId) return [];
    try {
      return (this.db.all('SELECT url FROM source_images WHERE source_id=? ORDER BY position', sourceId) as any[])
        .map((r) => String(r.url ?? ''))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * 幂等设定是否在素材库：置 1 写 saved_at=now/saved_from（已是 1 不刷新，
   * 重复调用不改时间与来源）；置 0 清 saved_at/saved_from。changed=本次是否真改了状态。
   */
  setSaved(id: string, workspaceId: string | undefined, saved: boolean, savedFrom?: string) {
    const r: any = this.detail(id, workspaceId);
    const scope = workspaceId ? ' AND workspace_id=?' : '';
    const scopeArgs = workspaceId ? [workspaceId] : [];
    let changed = false;
    if (saved && !r.saved) {
      this.db.run(
        'UPDATE sources SET saved=1, saved_at=?, saved_from=? WHERE id=?' + scope,
        now(), normalizeSavedFrom(savedFrom), id, ...scopeArgs,
      );
      changed = true;
    } else if (!saved && (r.saved || r.saved_at || r.saved_from)) {
      this.db.run(
        'UPDATE sources SET saved=0, saved_at=NULL, saved_from=NULL WHERE id=?' + scope,
        id, ...scopeArgs,
      );
      changed = Boolean(r.saved);
    }
    const after: any = this.detail(id, workspaceId);
    return {
      id: String(after.id),
      saved: Boolean(after.saved),
      saved_at: strOrNull(after.saved_at),
      saved_from: strOrNull(after.saved_from),
      changed,
    };
  }

  /** 批量幂等设定：只动本工作台行，不存在/跨台的 id 跳过；updated=真改状态的条数 */
  batchSetSaved(ids: string[], workspaceId: string, saved: boolean, savedFrom?: string) {
    const unique = [...new Set((ids ?? []).map((x) => String(x ?? '').trim()).filter(Boolean))];
    let updated = 0;
    for (const id of unique) {
      try {
        if (this.setSaved(id, workspaceId, saved, savedFrom ?? 'batch').changed) updated++;
      } catch { /* 不存在/不属本工作台：跳过，不整批失败 */ }
    }
    return { updated, saved };
  }

  /** 兼容旧调用（mcp/旧前端）：翻转状态，加入时记录来源；返回整行 */
  toggleSave(id: string, workspaceId?: string, savedFrom?: string) {
    const r: any = this.detail(id, workspaceId);
    this.setSaved(id, workspaceId, !r.saved, savedFrom);
    return this.detail(id, workspaceId);
  }

  /** 批量导入：逐条解析，单条失败不影响其它链接 */
  async importUrls(workspaceId: string, urls: string[]) {
    const results: any[] = [];
    for (const url of urls) {
      try {
        const row = await this.importFromUrl(workspaceId, url);
        results.push({ ok: true, url, id: row.id, title: row.title, platform: row.platform });
      } catch (e: any) {
        results.push({ ok: false, url, error: (e as Error).message });
      }
    }
    return { total: results.length, ok: results.filter((r) => r.ok).length, results };
  }

  /**
   * 文章解析（P0 消费入口）：单篇/批量粘贴（每行一链）→ 网关 /v1/parse/articles。
   *
   * 后端不信任前端：篇数/协议/内网地址在这里校验（validateArticleUrls），
   * 密钥只走服务端 gateway 配置；按网关 sync 上限 5 篇分批顺序调用，
   * 逐篇状态对齐 client_ref 返回，部分成功不整批失败，失败给人话原因。
   * 只回预览（标题/作者/字数/摘要），整篇 markdown 不进列表响应；
   * 保存时 saveParsedArticles 服务端重解析入库，不收前端回传的正文。
   */
  async parseArticles(workspaceId: string, body: any, ctx: { userId?: string } = {}) {
    const rows = validateArticleUrls(body ?? {});
    if (!rows.length) throw new BadRequestException('请粘贴文章链接，每行一条');
    const results: any[] = rows.map((r) =>
      r.url
        ? { input: r.input, url: r.url, status: 'failed', error: '解析未完成' }
        : { input: r.input, url: '', status: 'failed', error: r.reason ?? '链接无效' },
    );
    const valid = rows.map((r, i) => ({ ...r, index: i })).filter((r) => r.url);
    // >5 篇改真异步（P1）：建网关 job 后前台轮询逐篇进度，可取消/重试失败；
    // ≤5 保持下面同步分批体验。client_ref 编 workspace 做隔离（见 article-parse.ts）。
    if (articleParseMode(valid.length) === 'async') {
      const digest = createHash('sha256').update(valid.map((r) => r.url).join('\n')).digest('hex').slice(0, 24);
      const idempotencyKey = `metadream:${workspaceId}:async:${digest}:${Math.floor(Date.now() / 600_000)}`;
      try {
        const resp = await this.gateway.parseArticles(
          valid.map((r) => ({ url: r.url, client_ref: articleJobClientRef(workspaceId, r.index) })),
          { workspaceId, userId: ctx.userId },
          idempotencyKey,
          'async',
        );
        const jobId = String(resp?.job_id ?? '');
        if (!jobId) throw new Error('网关未返回解析任务 id');
        for (const r of valid) {
          results[r.index] = { input: r.input, url: r.url, status: 'queued' };
        }
        const invalidFailed = results.filter((r) => r.status === 'failed').length;
        return {
          mode: 'async',
          job_id: jobId,
          status: String(resp?.status ?? 'queued'),
          terminal: false,
          total: results.length,
          succeeded: 0,
          failed: invalidFailed,
          cancelled: 0,
          pending: valid.length,
          progress_pct: 0,
          results,
        };
      } catch (e: any) {
        const code =
          e?.code ??
          (e?.status === 401 ? 'unauthorized' : e?.status === 403 ? 'forbidden' : e?.status === 429 ? 'rate_limited' : 'gateway_unreachable');
        const error = humanizeParseError(code, e?.message);
        for (const r of valid) results[r.index] = { input: r.input, url: r.url, status: 'failed', error };
        return { mode: 'async', job_id: '', status: 'failed', terminal: true, total: results.length, succeeded: 0, failed: results.length, cancelled: 0, pending: 0, progress_pct: 100, results };
      }
    }
    for (let start = 0; start < valid.length; start += ARTICLE_PARSE_CHUNK) {
      const chunk = valid.slice(start, start + ARTICLE_PARSE_CHUNK);
      const items = chunk.map((r) => ({ url: r.url, client_ref: `row-${r.index}` }));
      // 幂等键按工作台+本批链接+10 分钟窗：同批重试不重复打网关，过期自然刷新
      const digest = createHash('sha256').update(chunk.map((r) => r.url).join('\n')).digest('hex').slice(0, 24);
      const idempotencyKey = `metadream:${workspaceId}:${digest}:${Math.floor(Date.now() / 600_000)}`;
      try {
        const resp = await this.gateway.parseArticles(
          items,
          { workspaceId, userId: ctx.userId },
          idempotencyKey,
        );
        const byRef = new Map<string, any>(
          (Array.isArray(resp?.results) ? resp.results : []).map((r: any) => [String(r?.client_ref ?? ''), r]),
        );
        for (const r of chunk) {
          const hit = byRef.get(`row-${r.index}`);
          if (hit?.status === 'succeeded' && hit.content) {
            results[r.index] = {
              input: r.input,
              url: r.url,
              status: 'succeeded',
              preview: toArticlePreview(hit.content, r.url),
            };
          } else if (hit) {
            results[r.index] = {
              input: r.input,
              url: r.url,
              status: 'failed',
              error: humanizeParseError(hit.error?.code, hit.error?.message),
            };
          } else if (resp?.mode === 'async' || resp?.status === 'queued') {
            results[r.index] = {
              input: r.input,
              url: r.url,
              status: 'failed',
              error: '网关返回了异步任务但未带逐篇结果，请稍后重试',
            };
          }
        }
      } catch (e: any) {
        // 整批调用失败（网关未配置/连不上/鉴权）：逐篇标同一人话原因，不假成功
        const code =
          e?.code ??
          (e?.status === 401 ? 'unauthorized' : e?.status === 403 ? 'forbidden' : e?.status === 429 ? 'rate_limited' : 'gateway_unreachable');
        const error = humanizeParseError(code, e?.message);
        for (const r of chunk) results[r.index] = { input: r.input, url: r.url, status: 'failed', error };
      }
    }
    const succeeded = results.filter((r) => r.status === 'succeeded').length;
    return { mode: 'sync', total: results.length, succeeded, failed: results.length - succeeded, results };
  }

  /**
   * async 任务查进度（P1）：代理网关 GET /v1/parse/jobs/:id。
   * workspace 隔离：逐条核对 client_ref 的 workspace 标记，不符一律「任务不存在」，
   * 不泄露别的 workspace 的任务是否存在；正文不下发，只回预览。
   */
  private async fetchOwnedArticleJob(workspaceId: string, jobId: string, ctx: { userId?: string } = {}) {
    const id = String(jobId ?? '').trim();
    if (!/^parse_job_[A-Za-z0-9_-]+$/.test(id)) throw new NotFoundException('解析任务不存在');
    let job: any;
    try {
      job = await this.gateway.parseJob(id, { workspaceId, userId: ctx.userId });
    } catch (e: any) {
      if (e?.status === 404) throw new NotFoundException('解析任务不存在');
      const code = e?.code ?? (e?.status === 401 ? 'unauthorized' : e?.status === 403 ? 'forbidden' : 'gateway_unreachable');
      throw new BadRequestException(humanizeParseError(code, e?.message));
    }
    if (!articleJobBelongsToWorkspace(job?.results, workspaceId)) {
      throw new NotFoundException('解析任务不存在');
    }
    return job;
  }

  async articleParseJob(workspaceId: string, jobId: string, ctx: { userId?: string } = {}) {
    return mapArticleJobView(await this.fetchOwnedArticleJob(workspaceId, jobId, ctx));
  }

  /** 取消 async 任务：先核对归属再代理网关（未开始取消、已完成保留），回最新进度 */
  async cancelArticleParseJob(workspaceId: string, jobId: string, ctx: { userId?: string } = {}) {
    await this.fetchOwnedArticleJob(workspaceId, jobId, ctx);
    try {
      await this.gateway.cancelParseJob(jobId, { workspaceId, userId: ctx.userId });
    } catch (e: any) {
      throw new BadRequestException(humanizeParseError(e?.code, e?.message));
    }
    return this.articleParseJob(workspaceId, jobId, ctx);
  }

  /** 重试失败条目：先核对归属；没有失败条目时网关明示，前台人话展示 */
  async retryArticleParseJob(workspaceId: string, jobId: string, ctx: { userId?: string } = {}) {
    await this.fetchOwnedArticleJob(workspaceId, jobId, ctx);
    let retried: number | undefined;
    try {
      const resp = await this.gateway.retryParseJob(jobId, { workspaceId, userId: ctx.userId });
      retried = typeof resp?.retried === 'number' ? resp.retried : undefined;
    } catch (e: any) {
      const msg = String(e?.message ?? '').replace(/^gateway:\s*/i, '');
      throw new BadRequestException(msg || '重试失败，稍后再试');
    }
    const view = await this.articleParseJob(workspaceId, jobId, ctx);
    return { ...view, ...(retried !== undefined ? { retried } : {}) };
  }

  /**
   * 保存解析成功的文章进素材库（sources，saved=1，saved_from='article_parse'）。
   *
   * 不收前端回传的标题/正文：只收链接，服务端重走网关解析（命中网关缓存）
   * 再入库，标来源平台与原文链接（canonical 优先）；同工作台同文已存在
   * 则不重复建行，补齐缺失正文/封面并标 duplicate。
   */
  async saveParsedArticles(workspaceId: string, body: any, ctx: { userId?: string } = {}) {
    // async 完成保存：只收 job_id（+可选 urls 子集），服务端按网关 job 结果入库，
    // 不收前端回传标题/正文，防篡改；归属核对同查进度（workspace 隔离）。
    if (body?.job_id) {
      const job = await this.fetchOwnedArticleJob(workspaceId, String(body.job_id), ctx);
      const wanted = Array.isArray(body?.urls) && body.urls.length
        ? new Set(body.urls.map((u: any) => String(u)))
        : null;
      const rows: { input: string; url: string; reason?: string }[] = [];
      const contents = new Map<string, { content?: any; error?: string }>();
      for (const r of Array.isArray(job?.results) ? job.results : []) {
        const url = String(r?.url ?? '');
        if (!url || (wanted && !wanted.has(url))) continue;
        rows.push({ input: url, url });
        if (r?.status === 'succeeded' && r?.content) contents.set(url, { content: r.content });
        else if (r?.status === 'failed') contents.set(url, { error: humanizeParseError(r?.error?.code, r?.error?.message) });
        else contents.set(url, { error: '该篇尚未解析成功（排队/解析中/已取消），未保存' });
      }
      if (!rows.length) throw new BadRequestException('该任务没有可保存的文章');
      return this.saveArticleRows(workspaceId, rows, contents);
    }
    const rows = validateArticleUrls(body ?? {});
    if (!rows.length) throw new BadRequestException('没有可保存的文章链接');
    const urls = rows.filter((r) => r.url).map((r) => r.url);
    const contents = await this.fetchArticleContents(workspaceId, urls, ctx);
    return this.saveArticleRows(workspaceId, rows, contents);
  }

  /** 入库共用段：同步保存（服务端重解析）与 async 保存（按 job 结果）同一套防重复/补齐逻辑 */
  private async saveArticleRows(
    workspaceId: string,
    rows: { input: string; url: string; reason?: string }[],
    contents: Map<string, { content?: any; error?: string }>,
  ) {
    const results: any[] = [];
    let saved = 0;
    let duplicates = 0;
    for (const row of rows) {
      if (!row.url) {
        results.push({ input: row.input, url: '', status: 'failed', error: row.reason ?? '链接无效' });
        continue;
      }
      const hit = contents.get(row.url);
      if (!hit?.content) {
        results.push({
          input: row.input,
          url: row.url,
          status: 'failed',
          error: hit?.error ?? '解析失败，未保存',
        });
        continue;
      }
      const c = hit.content;
      const preview = toArticlePreview(c, row.url);
      const canonical = preview.canonical_url || row.url;
      const existing = this.findSourceByArticleUrl(workspaceId, [canonical, preview.source_url, row.url]);
      const fulltext = String(c.markdown ?? '').trim() || String(c.text ?? '').trim();
      // 入库即转存封面/配图（预览阶段不转存，保存才拉图；失败保留外链）
      const rawImages = toAssets(c.images, 'parsed');
      const transfer = await this.transferImages([
        preview.cover_url, ...rawImages.map((a) => a.url),
      ]);
      if (preview.cover_url && transfer.map[preview.cover_url]) {
        preview.cover_original_url = preview.cover_url;
        preview.cover_url = transfer.map[preview.cover_url];
      }
      const images = rewriteImageUrls(rawImages, transfer.map);
      if (existing) {
        duplicates++;
        // 已在素材库的不刷新 saved_at/saved_from（幂等）；未加入的这次解析保存即加入
        const patch: string[] = existing.saved ? [] : ['saved=1', 'saved_at=?', 'saved_from=?'];
        const args: any[] = existing.saved ? [] : [now(), 'article_parse'];
        if (!isRealTranscript(String(existing.fulltext ?? '')) && fulltext) { patch.push('fulltext=?'); args.push(fulltext); }
        if ((!String(existing.title ?? '').trim() || /^导入作品 /.test(String(existing.title))) && preview.title) { patch.push('title=?'); args.push(preview.title); }
        if (!String(existing.cover_url ?? '').trim() && preview.cover_url) {
          patch.push('cover_url=?'); args.push(preview.cover_url);
          if (preview.cover_original_url) { patch.push('cover_original_url=?'); args.push(preview.cover_original_url); }
        }
        if (existing.platform === 'other' && preview.platform !== 'other') { patch.push('platform=?'); args.push(preview.platform); }
        if (patch.length) {
          this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=? AND workspace_id=?`, ...args, existing.id, workspaceId);
        }
        await this.mergeParsedArticle({ ...existing, url: canonical }, c, transfer);
        this.refreshCompleteness(existing.id);
        results.push({ input: row.input, url: row.url, status: 'duplicate', id: existing.id, title: preview.title, preview });
        continue;
      }
      const author = preview.publisher || preview.author || '本人导入';
      const created = this.create(workspaceId, {
        platform: preview.platform,
        title: preview.title,
        author,
        author_avatar_url: strOrNull(c.author?.avatar_url ?? c.publisher?.avatar_url),
        url: canonical,
        form: 'rich_article',
        likes: numOrNull(c.metrics?.likes ?? c.stats?.likes),
        reads: numOrNull(c.metrics?.reads ?? c.stats?.reads),
        watch: numOrNull(c.metrics?.watch ?? c.stats?.watch),
        comments: numOrNull(c.metrics?.comments ?? c.stats?.comments),
        collects: numOrNull(c.metrics?.collects ?? c.stats?.collects),
        shares: numOrNull(c.metrics?.shares ?? c.stats?.shares),
        published_at: preview.published_at ?? now(),
        fulltext,
        digest: strOrNull(c.summary ?? c.digest),
        blocks: rewriteImageUrls(
          Array.isArray(c.blocks) && c.blocks.length ? c.blocks : blocksFromText(fulltext, images),
          transfer.map,
        ),
        saved: 1,
        saved_from: 'article_parse',
        cover_url: preview.cover_url,
        cover_original_url: preview.cover_original_url ?? null,
        images,
      });
      saved++;
      results.push({ input: row.input, url: row.url, status: 'saved', id: created.id, title: preview.title, preview });
    }
    return { total: results.length, saved, duplicates, failed: results.length - saved - duplicates, results };
  }

  /** 保存入库专用：取整篇 ParsedContent（与 parseArticles 同分批/幂等口径，命中网关缓存） */
  private async fetchArticleContents(
    workspaceId: string,
    urls: string[],
    ctx: { userId?: string; force?: boolean },
  ): Promise<Map<string, { content?: any; error?: string }>> {
    const out = new Map<string, { content?: any; error?: string }>();
    for (let start = 0; start < urls.length; start += ARTICLE_PARSE_CHUNK) {
      const chunk = urls.slice(start, start + ARTICLE_PARSE_CHUNK);
      const digest = createHash('sha256').update(chunk.join('\n')).digest('hex').slice(0, 24);
      // 手动重新补采(force)幂等键每次唯一，不命中 10 分钟桶里的旧失败结果；
      // 网关侧微信验证熔断冷却仍生效，冷却中会明示截止时间、不打微信。
      const idempotencyKey = ctx.force
        ? `metadream:${workspaceId}:${digest}:force:${Date.now()}`
        : `metadream:${workspaceId}:${digest}:${Math.floor(Date.now() / 600_000)}`;
      try {
        const resp = await this.gateway.parseArticles(
          chunk.map((url, i) => ({ url, client_ref: `row-${start + i}` })),
          { workspaceId, userId: ctx.userId },
          idempotencyKey,
        );
        const byRef = new Map<string, any>(
          (Array.isArray(resp?.results) ? resp.results : []).map((r: any) => [String(r?.client_ref ?? ''), r]),
        );
        chunk.forEach((url, i) => {
          const hit = byRef.get(`row-${start + i}`);
          if (hit?.status === 'succeeded' && hit.content) out.set(url, { content: hit.content });
          else out.set(url, { error: humanizeParseError(hit?.error?.code, hit?.error?.message) });
        });
      } catch (e: any) {
        const code =
          e?.code ??
          (e?.status === 401 ? 'unauthorized' : e?.status === 403 ? 'forbidden' : e?.status === 429 ? 'rate_limited' : 'gateway_unreachable');
        const error = humanizeParseError(code, e?.message);
        for (const url of chunk) out.set(url, { error });
      }
    }
    return out;
  }

  /** 同工作台同文防重复：canonical/source/原链任一命中（含去跟踪参数后相等） */
  private findSourceByArticleUrl(workspaceId: string, candidates: string[]) {
    const keys = new Set(candidates.filter(Boolean).map((u) => articleDedupeKey(u)));
    if (!keys.size) return null;
    const rows = this.db.all(
      "SELECT * FROM sources WHERE workspace_id=? AND url IS NOT NULL AND url<>'' ORDER BY created_at DESC LIMIT 500",
      workspaceId,
    ) as any[];
    return rows.find((r) => keys.has(articleDedupeKey(String(r.url)))) ?? null;
  }

  /**
   * 导入单条作品链接：先解析真实元数据再入库。
   * 抖音短链 → 展开 → gateway /v1/collect/url；B 站 → 公开 view API；其余/失败 → 降级为纯链接。
   */
  async importFromUrl(workspaceId: string, rawUrl: string, savedFrom: SavedFrom = 'import') {
    const input = String(rawUrl || '').trim();
    if (!input) throw new NotFoundException('链接为空');
    const platform = this.detectPlatform(input);
    let meta: any = { title: `导入作品 ${input.slice(-8)}`, author: '本人导入', cover_url: '', fans: null, likes: null, published_at: now(), fulltext: '', aweme_id: '' };
    try {
      const url = await this.resolveShortUrl(input);
      if (platform === 'douyin') {
        if (this.gateway.configured) {
          const r = await this.gateway.url(url, { workspaceId, userId: this.risk?.userIdForRequest({}, workspaceId) });
          const v = toVideoItems(r.items ?? [], 'url')[0];
          if (v) {
            meta = {
              title: v.title || meta.title,
              author: v.author?.nickname || meta.author,
              author_id: v.author?.unique_id || null,
              author_avatar_url: v.author?.avatar_url || null,
              cover_url: v.cover_url || '',
              likes: v.stats?.likes ?? null,
              comments: v.stats?.comments ?? null,
              collects: v.stats?.collects ?? null,
              shares: v.stats?.shares ?? null,
              plays: v.stats?.plays ?? null,
              reads: v.stats?.reads ?? null,
              watch: v.stats?.watch ?? null,
              fans: v.author?.follower_count ?? null,
              published_at: v.published_at ?? v.fetched_at ?? now(),
              fulltext: v.body ?? '',
              digest: v.digest ?? null,
              form: v.form,
              video_url: v.video_url || null,
              duration: v.duration ?? null,
              topics: v.hashtags ?? [],
              images: v.images ?? [],
              aweme_id: v.aweme_id || '',
            };
          }
        }
      } else if (platform === 'bilibili') {
        const bv = url.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1];
        if (bv) {
          const { data: j } = await requestJson(
            `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bv)}`,
            {
              headers: { referer: 'https://www.bilibili.com/', 'user-agent': 'Mozilla/5.0' },
              timeoutMs: 12_000,
            },
          );
          const d = j?.data;
          if (d?.title) {
            meta = {
              title: d.title,
              author: d.owner?.name || '本人导入',
              cover_url: d.pic || '',
              likes: d.stat?.like ?? null,
              fans: null,
              published_at: d.pubdate ? new Date(d.pubdate * 1000).toISOString() : now(),
              fulltext: d.desc || '',
              aweme_id: '',
            };
          }
        }
      }
      // 公众号 / 小红书 / 通用页面：走网页正文解析，把 fulltext 与配图一起带进 sources。
      // 以前这里只有抖音与 B 站两条路，其它平台一律落 meta 兜底（正文为空），
      // 素材库点开图文/文章就只剩一个封面。解析失败不抛：保持原兜底，链接照样入库。
      let images: any[] = Array.isArray(meta.images) ? meta.images : [];
      if (!meta.fulltext && platform !== 'douyin') {
        try {
          const art = await resolveWebArticle(url);
          if (art) {
            images = art.images;
            meta = {
              ...meta,
              title: art.title || meta.title,
              author: art.author || meta.author,
              cover_url: art.cover_url || meta.cover_url,
              published_at: art.published_at || meta.published_at,
              fulltext: art.fulltext,
            };
          }
        } catch (e) {
          this.logger.warn(`网页正文解析失败，降级为纯链接: ${input.slice(0, 80)} · ${(e as Error).message}`);
        }
      }
      return this.create(workspaceId, { ...meta, images, url: platform === 'douyin' ? url : input, platform: platform === 'bilibili' ? 'other' : platform, saved: 1, saved_from: savedFrom });
    } catch (e) {
      this.logger.warn(`导入解析失败，降级为纯链接: ${input.slice(0, 80)} · ${(e as Error).message}`);
      return this.create(workspaceId, { ...meta, url: input, platform: platform === 'bilibili' ? 'other' : platform, saved: 1, saved_from: savedFrom });
    }
  }

  /** 短链展开：抖音 v.douyin.com 等，跟随 302 拿真链 */
  private async resolveShortUrl(url: string): Promise<string> {
    if (!/douyin\.com\/|b23\.tv|bilibili\.com\/|t\.co|youtu\.be/.test(url)) return url;
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12_000) });
      return res.url || url;
    } catch {
      return url;
    }
  }

  private detectPlatform(url: string): string {
    if (/douyin\.com|tiktok\.com/i.test(url)) return 'douyin';
    if (/bilibili\.com|b23\.tv/i.test(url)) return 'bilibili';
    if (/xiaohongshu\.com|xhslink\.com/i.test(url)) return 'xiaohongshu';
    if (/mp\.weixin\.qq\.com/i.test(url)) return 'wechat';
    if (/youtube\.com|youtu\.be/i.test(url)) return 'youtube';
    if (/x\.com|twitter\.com/i.test(url)) return 'x';
    return 'other';
  }

  extractQuote(body: { seconds?: number }) {
    return quote('transcription', { seconds: body.seconds ?? 300 });
  }

  /** 解析可播放视频直链：抖音按作品链接走 gateway 重解析；B站用公开 view+playurl；其它直链原样返回 */
  private async playableUrl(src: any): Promise<{ url: string; referer: string } | null> {
    const url = String(src.url || '');
    if (src.aweme_id && this.gateway.configured) {
      try {
        const link = /^https?:\/\//.test(url) ? url : `https://www.douyin.com/video/${src.aweme_id}`;
        const r = await this.gateway.url(link, { workspaceId: src.workspace_id ?? '', userId: this.risk?.userIdForRequest({}, src.workspace_id ?? '') });
        const c: any = (r.items ?? [])[0];
        const mediaUrl = String(c?.media?.[0]?.url ?? '');
        if (/^https?:\/\//.test(mediaUrl)) return { url: mediaUrl, referer: 'https://www.douyin.com/' };
      } catch (e) {
        this.logger.warn(`gateway 重解析播放地址失败，尝试原链: ${(e as Error).message}`);
      }
    }
    if (/bilibili\.com\/video\/(BV[0-9A-Za-z]+)/.test(url)) {
      const bv = url.match(/\/video\/(BV[0-9A-Za-z]+)/)![1];
      try {
        const head: any = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bv}`, {
          headers: { referer: 'https://www.bilibili.com/', 'user-agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(10_000),
        }).then((r) => r.json());
        const cid = head?.data?.cid;
        if (cid) {
          const play: any = await fetch(
            `https://api.bilibili.com/x/player/playurl?bvid=${bv}&cid=${cid}&qn=16&fnval=0`,
            { headers: { referer: 'https://www.bilibili.com/', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10_000) },
          ).then((r) => r.json());
          const dl = play?.data?.durl?.[0]?.url;
          if (dl) return { url: dl, referer: 'https://www.bilibili.com/' };
        }
      } catch (e) {
        this.logger.warn(`B站解析失败: ${(e as Error).message}`);
      }
    }
    if (/^https?:\/\//.test(url)) {
      // 关键防线：这里只接受「真的能当视频流打开」的直链。
      // 历史 bug——抖音重抓失败后直接把 https://www.douyin.com/video/xxx 当直链交给 ffmpeg，
      // 拿到的是一张 HTML 页面，ffmpeg 报 "Invalid data found when processing input"，
      // 用户侧表现为「提取原文用不了」。页面型 URL 一律不认。
      const isPage = /\/(video|note|explore|watch|status|p|discovery)\//i.test(url)
        || /douyin\.com|bilibili\.com\/video|youtube\.com\/watch|xiaohongshu\.com|xhslink\.com/i.test(url);
      const isDirect = /\.(mp4|m4v|mov|webm|m3u8|flv|mkv|mp3|m4a|wav)(\?|#|$)/i.test(url)
        || /\/(aweme|video\/tos|upos|mime_type=video)/i.test(url);
      if (isDirect && !isPage) {
        const referer = /douyin/.test(url) ? 'https://www.douyin.com/' : /bilibili/.test(url) ? 'https://www.bilibili.com/' : '';
        return { url, referer };
      }
      this.logger.warn(`不是可播放直链，已拒绝交给转写器: ${url.slice(0, 120)}`);
      return null;
    }
    return null;
  }

  /** 调本机 faster-whisper 脚本做真转写；返回 null 表示失败并记日志 */
  private runTranscription(url: string, referer: string, maxSeconds: number): Promise<{ fulltext: string; duration: number; segments: number } | null> {
    return new Promise((resolve) => {
      const outFile = path.join(os.tmpdir(), `md-asr-${uid()}.txt`);
      const python = transcribePython();
      const child = spawn(python, [
        TRANSCRIBE_SCRIPT, '--url', url, '--out', outFile,
        '--max-seconds', String(maxSeconds), '--referer', referer,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); }, 20 * 60_000);
      child.stdout?.on('data', (d) => { stdout += d.toString(); });
      child.stderr?.on('data', (d) => { stderr += d.toString(); });
      child.on('close', (code) => {
        clearTimeout(timer);
        let meta: any = {};
        try { meta = JSON.parse(stdout.trim().split('\n').pop() || '{}'); } catch { /* noop */ }
        let fulltext = '';
        try { fulltext = fs.readFileSync(outFile, 'utf8').trim(); } catch { /* noop */ }
        try { fs.unlinkSync(outFile); } catch { /* noop */ }
        if (code === 0 && meta.ok && fulltext) {
          resolve({ fulltext, duration: meta.duration ?? 0, segments: meta.segments ?? 0 });
        } else {
          this.logger.warn(`本地转写失败 code=${code} meta=${stdout.slice(0, 300)} stderr=${stderr.slice(-200)}`);
          resolve(null);
        }
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        this.logger.warn(`本地转写进程启动失败: ${e.message}`);
        resolve(null);
      });
    });
  }

  /**
   * 文案兜底：拿不到视频直链时，至少把这条素材「已有的文字」交给用户——
   * 标题、作者、平台、原始链接。抖音/小红书的标题本身就是发布者写的完整文案，
   * 对「提取原文去改写」这个真实用途来说，它比一个空白面板有用得多。
   */
  private metadataText(src: any): string {
    const lines: string[] = [];
    const title = String(src.title ?? '').trim();
    const author = String(src.author ?? '').trim();
    const platform = String(src.platform ?? '').trim();
    if (title) lines.push(title);
    if (author || platform) lines.push(`作者：${author || '未知'}${platform ? `（${platform}）` : ''}`);
    if (src.url) lines.push(`原链接：${src.url}`);
    return lines.join('\n');
  }

  extract(workspaceId: string, id: string, seconds = 300) {
    const src = this.detail(id, workspaceId);
    const q = this.extractQuote({ seconds });
    this.billing.charge('transcription', `链接提取转写 ${src.title.slice(0, 12)}`, q.credits, id, workspaceId);
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'transcription',
      label: `提取全文 · ${src.title.slice(0, 12)}`,
      credits: q.credits,
      payload: { source_id: id },
      run: async () => {
        // 已转写过的直接返回，避免重复扣算力。
        // 但「文案兜底」写进去的占位内容不算真转写——它是靠 `原链接：` 这行标记识别的，
        // 否则用户点第二次会被缓存挡住，永远拿不到完整口播稿。
        const cached = String(src.fulltext ?? '');
        if (isRealTranscript(cached)) {
          return { source_id: id, chars: cached.length, fulltext: cached, cached: true };
        }
        const target = await this.playableUrl(src);
        if (!target) {
          // 拿不到直链不再让整个任务失败：降级交付文案，并明确告诉用户缺的是哪一段。
          const text = this.metadataText(src);
          if (text.trim().length > 0) {
            this.db.run('UPDATE sources SET fulltext=? WHERE id=?', text, id);
            return {
              source_id: id,
              chars: text.length,
              fulltext: text,
              partial: true,
              engine: 'metadata-fallback',
              reason:
                '没有取到可播放的视频直链（上游抓取配额不足或平台改版），已改为提取这条素材的文案信息。完整口播稿需要视频直链恢复后再试。',
            };
          }
          throw new Error('该素材既没有可播放的视频直链，也没有可用的文案信息');
        }
        const result = await this.runTranscription(target.url, target.referer, seconds);
        if (!result) {
          // 有直链但转写失败：同样降级到文案，避免用户白等一场拿到空白
          const text = this.metadataText(src);
          if (text.trim().length > 0) {
            // 降级交付也要落库：否则前端刷新/切页后，这条素材又变回「没有全文」，
            // 而 job 已经显示成功——用户会以为提取白跑了。上面「没直链」那条分支
            // 一开始就写了库，这里漏了，是个真实存在过的 bug。
            this.db.run('UPDATE sources SET fulltext=? WHERE id=?', text, id);
            return {
              source_id: id,
              chars: text.length,
              fulltext: text,
              partial: true,
              engine: 'metadata-fallback',
              reason: '视频直链已取到但本地语音转写失败，已改为提取这条素材的文案信息。请检查 faster-whisper 环境后重试完整转写。',
            };
          }
          throw new Error('本地语音转写失败，请检查 python/faster-whisper 与视频直链');
        }
        this.db.run('UPDATE sources SET fulltext=? WHERE id=?', result.fulltext, id);
        return { source_id: id, chars: result.fulltext.length, fulltext: result.fulltext, duration: result.duration, segments: result.segments, engine: 'faster-whisper', model: runtimeConfigString('transcribe.model', 'small') };
      },
    });
    return { job_id: job.id, credits: q.credits, breakdown: q.breakdown };
  }

  /**
   * 卡片上的「文案分析」。
   *
   * 结构判定是规则算的（免费、立刻有结果），只有「评论需求」要调模型。
   * 所以这里分两段：没评论样本就完全不扣分，有样本才走 analysis 计价。
   * 之前这类按钮只有一条路径「点了就跳去成稿页」，用户根本看不到分析结论。
   */
  async analyzeCopy(workspaceId: string, sourceId: string) {
    const row = this.detail(sourceId, workspaceId);
    const src = this.decorate(row, workspaceId, this.rules(workspaceId));

    const comments = await this.commentsOf(workspaceId, src);
    const copy = this.analyses.analyzeCopy(src, comments.map((c) => c.content));

    // 先确认有评论样本再扣分：没有样本就没什么可归纳的，
    // 结构拆解是本地规则算的，本来也不该收费。用户点了按钮却什么都没生成还被扣分，是最差体验。
    // 扣分放在模型返回之后：模型超时/失败没归纳出结果时，本次不收费。
    let needs: any = null;
    let credits = 0;
    if (comments.length) {
      const q = quote('analysis', {});
      needs = await this.analyses.commentNeeds(src, comments.map((c) => c.content), workspaceId);
      if (needs?.groups?.length) {
        credits = q.credits;
        this.billing.charge('analysis', `评论需求分析 ${String(src.title).slice(0, 12)}`, credits, sourceId, workspaceId);
      }
    } else {
      needs = await this.analyses.commentNeeds(src, [], workspaceId);
    }

    const payload = { ...copy, comments: needs, credits };
    this.analyses.save(workspaceId, sourceId, 'copy', payload, '', credits);
    return payload;
  }

  /**
   * 「选题拆解」：这条素材能衍生成哪几个可拍的切口。
   *
   * 保存进 source_analyses.payload 的这份必须是**自解释**的（PRD §4.5）：
   * 带上 mode / industry / created_at / credits，抽屉打开时只读记录就能把状态条
   * 「生成于 … · 消耗 N 积分」和「第 N 次生成」渲染出来，不用再拼别的接口。
   */
  async analyzeAngles(workspaceId: string, sourceId: string, body: { mode?: string; industry?: string }) {
    const row = this.detail(sourceId, workspaceId);
    const rules = this.rules(workspaceId);
    this.refreshImageCounts(workspaceId);
    const src = this.decorate(row, workspaceId, rules);
    const profile: any = this.db.get('SELECT * FROM profiles WHERE workspace_id = ?', workspaceId);
    const mode = body?.mode === 'hotspot' ? 'hotspot' : 'viral';

    // 先拆解、后计费：模型超时/没返回内容时不给用户白扣分（参考站也是「平台失败退回」）
    const q = quote('analysis', {});
    const result = await this.analyses.angles(src, {
      mode,
      industry: body?.industry,
      workspaceId,
      track: profile?.track,
      // 时效口径跟采集回看窗口一致（collect_rules.days，默认 7 天）
      windowDays: rules.days,
    });
    const got = Array.isArray(result?.topics) && result.topics.length > 0;
    const credits = got ? q.credits : 0;
    if (credits > 0) {
      this.billing.charge('analysis', `选题拆解 ${String(src.title).slice(0, 12)}`, credits, sourceId, workspaceId);
    }
    const createdAt = now();
    const payload = {
      ...result,
      mode,
      industry: result.industry ?? '',
      credits,
      created_at: createdAt,
      source_title: src.title,
      source_url: src.url,
    };
    const id = this.analyses.save(workspaceId, sourceId, 'angles', payload, '', credits);
    const total = (this.db.get(
      'SELECT COUNT(*) AS n FROM source_analyses WHERE workspace_id=? AND source_id=? AND kind=?',
      workspaceId, sourceId, 'angles',
    ) as any)?.n ?? 1;
    // 与 GET 返回同形状：抽屉「重新生成」后直接拿这份渲染，不必再 GET 一次
    return { id, payload, created_at: createdAt, model: '', seq: total, total };
  }

  /**
   * 已经跑过的分析结果。
   * mode 可选：选题拆解有 viral / hotspot 两种，抽屉切模式要读该模式最近的一份，
   * 不带 mode 就取最近一份（旧调用方行为不变）。
   */
  analysis(workspaceId: string, sourceId: string, kind: string, mode?: string) {
    if (kind !== 'copy' && kind !== 'angles') throw new NotFoundException('不支持的分析类型');
    return this.analyses.latest(workspaceId, sourceId, kind, mode);
  }

  /**
   * 批量提取全文：一次把批选的多条排进队列。
   *
   * 参考站的做法也是这个——点「提取全文」后立刻返回，任务在后台跑，
   * 用户可以继续翻卡片、切页面。这里逐条复用单条的 extract，
   * 积分按条结算，任何一条失败不影响其它条。
   */
  async extractBatch(workspaceId: string, ids: string[], seconds = 1800) {
    const results: any[] = [];
    for (const id of ids) {
      try {
        const row = this.detail(id, workspaceId);
        // 已经有真正文的直接跳过，不重复扣分
        if (this.hasRealFulltext(row.fulltext)) {
          results.push({ source_id: id, title: row.title, skipped: true, reason: '已有全文' });
          continue;
        }
        const r = this.extract(workspaceId, id, seconds);
        results.push({ source_id: id, title: row.title, job_id: r.job_id, credits: r.credits });
      } catch (e: any) {
        results.push({ source_id: id, error: e?.message ?? '排队失败' });
      }
    }
    return {
      total: results.length,
      queued: results.filter((r) => r.job_id).length,
      skipped: results.filter((r) => r.skipped).length,
      failed: results.filter((r) => r.error).length,
      credits: results.reduce((n, r) => n + Number(r.credits ?? 0), 0),
      results,
    };
  }

  /**
   * 取这条素材的评论样本。
   *
   * 走视频情报的预览接口——评论抓取（上游详情 → Apify 兜底）只在那里实现过一次，
   * 这里再写一遍就是第二套逻辑。取不到就返回空数组，由上层如实说「暂无评论样本」。
   */
  private async commentsOf(workspaceId: string, src: any): Promise<Array<{ content: string }>> {
    if (!this.videoIntel) return [];
    try {
      const detail: any = await this.videoIntel.preview(workspaceId, src.id, src);
      const list = Array.isArray(detail?.comments) ? detail.comments : [];
      return list.map((c: any) => ({ content: String(c?.content ?? '') })).filter((c) => c.content.trim());
    } catch (e) {
      this.logger.warn(`评论样本获取失败(${src.id}): ${(e as Error).message}`);
      return [];
    }
  }

  topicsQuote() {
    return quote('topic_daily', {});
  }

  async topics(workspaceId: string) {
    const profile: any = this.db.get('SELECT * FROM profiles WHERE workspace_id = ?', workspaceId);
    const track = profile?.track || 'AI自媒体';
    const all = await this.realRows(workspaceId);
    // 主赛道优先取抖音；工作台里没有抖音素材时退回全平台，避免「有素材但推荐为空」
    const pool = all.filter((r) => r.platform === 'douyin').length
      ? all.filter((r) => r.platform === 'douyin')
      : all;
    const rows = [...pool]
      .sort((a, b) => {
        // 有封面的优先（前端展示需要），其余仍按热度排，不因为缺封面被整条丢弃
        const cover = (x: any) => (x.cover_url ? 1 : 0);
        return cover(b) - cover(a) || (b.metrics?.likes ?? 0) - (a.metrics?.likes ?? 0);
      })
      .slice(0, 4);
    // reason 只报事实：来源（采集/手工导入）+ 真实指标。本地兜底池里可能全是
    // 零互动或手工导入素材，写死「真实热榜·互动居前列」就是失真。
    const reasonOf = (r: any) => {
      const m = r.metrics ?? this.realMetrics(r);
      const plat = platformLabel(r.platform as any) || '其他来源';
      const origin = r.saved ? `手工导入/解析保存 · ${plat}` : `${plat}采集素材`;
      const likes = m.likes as number | null;
      if (likes === null) return `${origin}，点赞未取得，暂无互动数据支撑热度判断，可作选题参考。`;
      if (likes === 0) return `${origin}，点赞 0，暂无互动热度，可作选题参考。`;
      const fans = m.fans as number | null;
      const fansPart = fans !== null ? `，作者粉丝 ${fmt(fans)}` : '，粉丝数未取得';
      const lowFansPart = r.low_fans ? '，属低粉高赞线索' : '';
      return `${origin} · 点赞 ${fmt(likes)}${fansPart}${lowFansPart}，可与你的口播风格结合。`;
    };
    return {
      date: new Date().toISOString().slice(0, 10),
      track,
      adapter: this.gateway.configured ? 'genesis_gateway' : 'seed_fixture',
      topics: rows.map((r: any) => ({
        id: r.id,
        title: `${track}：${r.title}`,
        reason: reasonOf(r),
        source_id: r.id,
        cover_url: r.cover_url,
        cover: r.cover,
        url: r.url,
        author: r.author,
        author_info: r.author_info,
        form: r.form,
        platform: r.platform,
        stats: r.stats,
        image_count: r.image_count,
        completeness: r.completeness,
        content: r.content ? { ...r.content, title: `${track}：${r.title}` } : r.content,
        likes: r.metrics?.likes ?? null,
        fans: r.metrics?.fans ?? null,
      })),
    };
  }

  /**
   * 旧「飙升选题」已下线（七点 P0-7）：原实现本期/上期数与环比、升温曲线
   * 大半是估算合成（点赞推条数、/3.7 造基线、写死曲线形状），呈现却像真趋势。
   * 真变化改走 GET sources/trend 双窗聚合；此路由只回空+明示，
   * 让任何旧前端/缓存都拿不到合成数，而不是继续展示假环比。
   */
  async rising(_workspaceId: string) {
    return {
      date: new Date().toISOString().slice(0, 10),
      deprecated: true,
      topics: [],
      message: '飙升选题的估算环比已下线，变化请看选题推荐抽屉的双窗聚合。',
    };
  }

  /** 当前工作台的采集规则：没配过就回落到中性默认值 */
  private rules(workspaceId: string) {
    const row = this.db.get('SELECT collect_rules, platform_config FROM workspace_settings WHERE workspace_id = ?', workspaceId) as any;
    let parsed: any = {};
    if (row?.collect_rules) {
      try { parsed = JSON.parse(row.collect_rules); } catch { parsed = {}; }
    }
    let pc: any = {};
    if (row?.platform_config) {
      try { pc = JSON.parse(row.platform_config); } catch { pc = {}; }
    }
    const sourceKeys = platformsFor('sources').map((p) => p.key) as string[];
    const sourceKeySet = new Set(sourceKeys);
    // 优先统一配置 platform_config.enabledPlatforms ∩ sources 面；为空或缺省回落 collect_rules.platforms
    const enabledKeys = Array.isArray(pc?.enabledPlatforms)
      ? pc.enabledPlatforms.map((k: string) => normalizePlatform(String(k ?? ''))).filter((k: string) => sourceKeySet.has(k))
      : [];
    const fallbackKeys = Array.isArray(parsed.platforms) && parsed.platforms.length
      ? parsed.platforms.map((k: string) => normalizePlatform(String(k ?? ''))).filter((k: string) => sourceKeySet.has(k))
      : [];
    const platforms = enabledKeys.length
      ? enabledKeys
      : fallbackKeys.length
        ? fallbackKeys
        : sourceKeys.slice(0, 3);
    const clampInt = (v: any, fallback: number, min: number, max: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    // 分平台门槛（稿序形态）：抖音最低点赞 1000、小红书 100、公众号最低阅读 1000。
    // 旧版全局 min_likes 不再套所有平台——用户把全局改到 500 仍采不到，
    // 因为小红书 494 条里 ≥500 的只有 62 条、公众号点赞 ≥500 的只有 4/520 条。
    // 存量规则没有分平台字段时直接用默认值，不拿旧全局值推导（推导等于把 bug 留着）。
    const clampMap = (v: any, defaults: Record<string, number>) => {
      const out: Record<string, number> = { ...defaults };
      if (v && typeof v === 'object') {
        for (const [k, val] of Object.entries(v)) out[normalizePlatform(k)] = clampInt(val, out[normalizePlatform(k)] ?? 0, 0, 100_000_000);
      }
      return out;
    };
    const platformMinLikes = clampMap(parsed.platform_min_likes, DEFAULT_PLATFORM_MIN_LIKES);
    const platformMinReads = clampMap(parsed.platform_min_reads, DEFAULT_PLATFORM_MIN_READS);
    return {
      keywords: (Array.isArray(parsed.keywords) ? parsed.keywords : []).map((k: any) => String(k).trim()).filter(Boolean).slice(0, 20),
      platforms,
      per_platform: clampInt(parsed.per_platform, 10, 1, 50),
      low_fans_max: clampInt(parsed.low_fans_max, 10000, 0, 100_000_000),
      // 低粉爆款判定门槛与采集硬门槛分开：前者是选题标签口径，后者是分平台入库闸
      low_fans_min_likes: clampInt(parsed.low_fans_min_likes, 1000, 0, 10_000_000),
      platform_min_likes: platformMinLikes,
      platform_min_reads: platformMinReads,
      // 兼容旧前端/旧调用方：min_likes = 抖音门槛
      min_likes: platformMinLikes.douyin ?? 1000,
      days: clampInt(parsed.days, 7, 0, 365),
      exclude: (Array.isArray(parsed.exclude) ? parsed.exclude : []).map((k: any) => String(k).trim()).filter(Boolean).slice(0, 20),
      monitor_note: String(parsed.monitor_note ?? '').slice(0, 500),
    };
  }

  /** 采集免费（定版）：报价恒 0、不进购物车收费行、不入账本；规则/通道状态照常回给前端。
   *  credits/breakdown/line_items 在此显式写死 0/空，不再经 quote() 间接取值——
   *  免得定价表/PRICES 日后被改回非 0 时报价与「采集免费」按钮、购物车口径不一致。 */
  collectQuote(workspaceId: string, _body: { keywords?: number; platforms?: number } = {}) {
    const r = this.rules(workspaceId);
    return {
      kind: 'collection',
      credits: 0,
      breakdown: [] as Array<{ label: string; credits: number }>,
      line_items: [] as Array<Record<string, unknown>>,
      list_credits: 0,
      free: true,
      free_note: '采集免费，不扣积分',
      rules: r,
      channel: this.channelInfo(r),
    };
  }

  /** 通道状态：configured 只代表配了 key，不代表网关活着；活没活要真调一次才知道 */
  private channelInfo(r: ReturnType<SourcesService['rules']>) {
    const supported = r.platforms.filter((k) => (TO_GATEWAY as any)[k]);
    const unsupported = r.platforms.filter((k) => !(TO_GATEWAY as any)[k]);
    return {
      configured: this.gateway.configured,
      supported_platforms: supported,
      unsupported_platforms: unsupported,
      reason: !this.gateway.configured
        ? '采集通道未配置：管理员需在后台配置中心填写网关地址与网关 Key（GATEWAY_URL / GATEWAY_KEY），并确认网关采集供给已开通对应平台账号/额度。'
        : unsupported.length
          ? `以下平台网关暂不支持采集：${unsupported.map((k) => platformLabel(k as any)).join('、')}，本次只采 ${supported.map((k) => platformLabel(k as any)).join('、') || '无'}。`
          : '',
    };
  }

  /**
   * 保存采集规则到本工作台（workspace_settings.collect_rules）。
   * 只合并采集字段，不动平台清单与其它阶段规则——平台清单由工作台统一配置维护，
   * 在这里顺手改会把一稿多吃平台也搅进来。保存后 rules() 立刻读到新值，
   * 抽屉回显与按规则采集用同一份，不再出现「填了但没存、刷新被覆盖」。
   */
  saveCollectRules(workspaceId: string, body: any = {}) {
    const row = this.db.get('SELECT collect_rules FROM workspace_settings WHERE workspace_id = ?', workspaceId) as any;
    if (!row) throw new NotFoundException('工作台不存在或尚未初始化设置');
    let parsed: any = {};
    try { parsed = JSON.parse(row.collect_rules || '{}'); } catch { parsed = {}; }
    const list = (v: any) => (Array.isArray(v) ? v : String(v ?? '').split(/[,，\n]/))
      .map((k: any) => String(k).trim()).filter(Boolean).slice(0, 20);
    const clampInt = (v: any, fallback: number, min: number, max: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    const cur = this.rules(workspaceId);
    // 分平台门槛合并保存；旧调用方只传 min_likes 时只改抖音，不再一刀切所有平台
    const mergeMap = (incoming: any, base: Record<string, number>) => {
      const out = { ...base };
      if (incoming && typeof incoming === 'object') {
        for (const [k, v] of Object.entries(incoming)) out[normalizePlatform(k)] = clampInt(v, out[normalizePlatform(k)] ?? 0, 0, 100_000_000);
      }
      return out;
    };
    const platformMinLikes = mergeMap(body.platform_min_likes, cur.platform_min_likes);
    if (body.platform_min_likes === undefined && body.min_likes !== undefined) {
      platformMinLikes.douyin = clampInt(body.min_likes, cur.platform_min_likes.douyin ?? 1000, 0, 10_000_000);
    }
    const platformMinReads = mergeMap(body.platform_min_reads, cur.platform_min_reads);
    const next = {
      ...parsed,
      keywords: body.keywords !== undefined ? list(body.keywords) : cur.keywords,
      exclude: body.exclude !== undefined ? list(body.exclude) : cur.exclude,
      per_platform: clampInt(body.per_platform, cur.per_platform, 1, 50),
      days: clampInt(body.days, cur.days, 0, 365),
      platform_min_likes: platformMinLikes,
      platform_min_reads: platformMinReads,
      min_likes: platformMinLikes.douyin ?? 1000,
      monitor_note: body.monitor_note !== undefined ? String(body.monitor_note ?? '').slice(0, 500) : cur.monitor_note,
    };
    this.db.run(
      'UPDATE workspace_settings SET collect_rules=?, updated_at=? WHERE workspace_id=?',
      JSON.stringify(next), now(), workspaceId,
    );
    const rules = this.rules(workspaceId);
    return { ok: true, rules, channel: this.channelInfo(rules) };
  }

  /** 已保存规则 + 通道状态（抽屉打开时回显用） */
  collectRules(workspaceId: string) {
    const rules = this.rules(workspaceId);
    return { rules, channel: this.channelInfo(rules) };
  }

  private isDemoWorkspace(workspaceId: string) {
    return workspaceId === DEMO_WORKSPACE_ID;
  }

  /**
   * 采集批次落库（热点分析 P1）：collect job 完成（成功/降级/demo）写一行，
   * 数字与当次 collect 响应同源，图7 近 N 批直接读这里，不再靠前端 localStorage。
   * 落库失败只记日志不拖垮采集结果——批次是分析证据，不是采集本身。
   */
  private recordCollectRun(input: {
    workspaceId: string; startedAt: string; mode: string; trigger?: string;
    fetched: number; added: number; updated: number;
    filtered_exclude?: number; filtered_min_likes?: number; filtered_min_reads?: number;
    filtered_days?: number; filtered_unavailable?: number;
    degraded?: boolean; channelSummary?: Record<string, unknown>;
  }): string | null {
    try {
      const id = uid();
      this.db.run(
        `CREATE TABLE IF NOT EXISTS collect_runs (
          id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, started_at TEXT NOT NULL,
          finished_at TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'rules',
          trigger TEXT NOT NULL DEFAULT 'manual',
          fetched INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0,
          updated INTEGER NOT NULL DEFAULT 0, filtered_exclude INTEGER NOT NULL DEFAULT 0,
          filtered_min_likes INTEGER NOT NULL DEFAULT 0, filtered_min_reads INTEGER NOT NULL DEFAULT 0,
          filtered_days INTEGER NOT NULL DEFAULT 0, filtered_unavailable INTEGER NOT NULL DEFAULT 0,
          degraded INTEGER NOT NULL DEFAULT 0, channel_summary TEXT NOT NULL DEFAULT '{}')`,
      );
      // 存量库自愈：storage migrate 正常会先补 trigger 列，这里兜底防批次落库失败
      try {
        const cols = this.db.all('PRAGMA table_info(collect_runs)') as Array<{ name: string }>;
        if (cols.length && !cols.some((c) => c.name === 'trigger')) {
          this.db.run("ALTER TABLE collect_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'manual'");
        }
      } catch { /* 补列失败由下方 INSERT 报错统一记日志 */ }
      const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
      this.db.run(
        `INSERT INTO collect_runs
          (id, workspace_id, started_at, finished_at, mode, trigger, fetched, added, updated,
           filtered_exclude, filtered_min_likes, filtered_min_reads, filtered_days,
           filtered_unavailable, degraded, channel_summary)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, input.workspaceId, input.startedAt, now(), input.mode,
        input.trigger === 'schedule' ? 'schedule' : 'manual',
        n(input.fetched), n(input.added), n(input.updated),
        n(input.filtered_exclude), n(input.filtered_min_likes), n(input.filtered_min_reads),
        n(input.filtered_days), n(input.filtered_unavailable),
        input.degraded ? 1 : 0, JSON.stringify(input.channelSummary ?? {}),
      );
      return id;
    } catch (e) {
      this.logger.warn(`collect_runs 落库失败：${(e as Error).message}`);
      return null;
    }
  }

  /**
   * 按规则采集 / 热点采集。
   *
   * 旧实现的问题（用户反馈「规则采集不出来数据」的根因）：
   *  1. 只调 gateway 热榜组合接口，完全不用用户填的关键词/排除词/点赞/时间规则，
   *     采回来的和规则无关，还经常是已入库的重复条目；
   *  2. 重复条目 upsert 返回 added=0 就被当成「通道未返回作品」降级，
   *     且 degraded 不退分——收了钱、没数据、前端还报「采集完成」；
   *  3. 每平台条数被 Math.min(10, ...) 截断，填多少都最多 10 条热榜。
   *
   * 新实现：rules 模式按「平台 × 关键词」逐个走 gateway 关键词搜索，
   * 再按排除词 / 最低点赞 / 发布时间范围过滤、去重、按点赞排序，
   * 每平台最多入库 per_platform 条；过滤掉多少、为什么，全部计数回给前端。
   * hot 模式保留热榜组合接口（语义就是抓热榜，不套关键词规则）。
   * 通道未配置 / 没关键词 / 平台全不支持在扣分前就明确报错，不先扣钱再降级。
   */
  collect(
    workspaceId: string,
    body: { keywords?: number; platforms?: number; words?: string[]; mode?: string } = {},
    ctx: { ip?: string; userId?: string; trigger?: 'manual' | 'schedule'; budget_downgraded?: boolean } = {},
  ) {
    const r = this.rules(workspaceId);
    // incremental 只由定时调度内部触发；前端传什么都只会落到 hot/rules，trigger 同理不信 body
    const mode = body.mode === 'hot' ? 'hot' : body.mode === 'incremental' ? 'incremental' : 'rules';
    const trigger = ctx.trigger === 'schedule' ? 'schedule' : 'manual';
    // 同工作台互斥：已有采集 job 在跑就回它的 job_id 让调用方等同一轮，
    // 手动与定时撞车不双跑、不双插（检查+enqueue 同步执行，单进程内原子）。
    try {
      const running = this.db.get(
        `SELECT id, payload FROM jobs WHERE workspace_id = ? AND type = 'collection'
          AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`,
        workspaceId,
      ) as any;
      if (running?.id) {
        let runningMode = mode;
        try { runningMode = JSON.parse(running.payload || '{}').mode || mode; } catch { /* 坏 payload 用本次 mode */ }
        return {
          job_id: String(running.id), already_running: true, credits: 0, breakdown: [],
          free: true, free_note: '采集免费，不扣积分', rules: r, words: [],
          mode: runningMode, trigger, channel: this.channelInfo(r),
        };
      }
    } catch { /* jobs 表异常时不挡采集，下方 enqueue 会如实报错 */ }
    const channel = this.channelInfo(r);
    const demo = this.isDemoWorkspace(workspaceId);
    if (!demo) {
      if (!channel.configured) throw new BadRequestException(channel.reason);
      if (!channel.supported_platforms.length) {
        throw new BadRequestException(`当前采集平台（${r.platforms.map((k) => platformLabel(k as any)).join('、') || '未配置'}）网关均不支持采集，请在工作台设置里把平台改成抖音/小红书/视频号等已支持平台。`);
      }
      if (mode !== 'hot' && !r.keywords.length && !(Array.isArray(body.words) && body.words.some((w) => String(w ?? '').trim()))) {
        throw new BadRequestException('还没保存采集关键词：先在「采集规则」里填关键词并点「立即保存采集规则」，再按规则采集。');
      }
    }
    // body.words 显式覆盖本次采集关键词（AI 助手按主题选题用），不改已保存的采集规则
    const bodyWords = Array.isArray(body.words)
      ? body.words.map((w) => String(w ?? '').trim()).filter(Boolean).slice(0, 13)
      : [];
    const words = mode === 'hot' ? [] : (bodyWords.length ? bodyWords : r.keywords.slice(0, 13));
    // 采集免费（定版）：不预扣、不退差、不入积分账本；只记用量/网关成本账，
    // 消耗异常由网关风控报警、后台处罚（限流/IP 禁止/封禁需管理员确认）。
    const q = { credits: 0, breakdown: [] as Array<{ label: string; credits: number }> };
    const usageId = this.risk?.recordCollectAttempt(workspaceId, ctx.userId ?? '', ctx.ip ?? '', mode) ?? '';
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'collection',
      label: mode === 'hot' ? '热点采集' : mode === 'incremental' ? '选题增量同步' : '按规则采集',
      credits: q.credits,
      payload: { mode, trigger, rules: r, words },
      run: async () => {
        const startedAt = now();
        if (!channel.configured && demo) {
          const allowed = new Set<string>(r.platforms);
          const added = this.ensureSeed(workspaceId, true, allowed).filter((row: any) => allowed.has(row.platform));
          const total = this.ensureSeed(workspaceId, false, allowed).filter((row: any) => allowed.has(row.platform)).length;
          this.risk?.finishCollectAttempt(usageId, { added: added.length, status: 'demo' });
          const collectRunId = this.recordCollectRun({
            workspaceId, startedAt, mode, trigger, fetched: added.length, added: added.length, updated: 0,
            channelSummary: { adapter: 'seed_fixture', per_platform: {} },
          });
          return { added: added.length, updated: 0, total, rules: r, words, adapter: 'seed_fixture', mode, free: true, credits: 0, collect_run_id: collectRunId, topic_ids: added.map((row: any) => String(row.id)) };
        }

        const stats = {
          fetched: 0, kept: 0, added: 0, updated: 0,
          filtered_exclude: 0, filtered_min_likes: 0, filtered_min_reads: 0, filtered_days: 0, filtered_unavailable: 0, unknown_time: 0, unknown_metric: 0, duplicates: 0, cache_hits: 0, gateway_calls: 0, cache_refunded: 0, cost_fen: 0, unchanged_calls: 0, backoff_calls: 0, no_match_calls: 0,
        };
        const hotCheck = { platforms: 0, word_count: 0, cached_count: 0, unchanged_count: 0, backoff_count: 0 };
        // 网关退避（429 collect_backoff）：记跳过不计失败不降级，继续其他平台/词
        const backoffSkips: string[] = [];
        let backoffRetryAfterAt: string | null = null;
        const noteBackoff = (label: string, e: any) => {
          stats.backoff_calls++;
          const retry = e?.retry_after_at ?? e?.detail?.retry_after_at ?? null;
          if (retry && (!backoffRetryAfterAt || String(retry) > backoffRetryAfterAt)) backoffRetryAfterAt = String(retry);
          backoffSkips.push(`${label}：退避跳过${retry ? `（${retry} 后再试）` : ''}`);
        };
        // 梦媒内部 trigger=schedule 落 collect_runs；网关契约是 scheduled，边界翻译
        const gwTrigger = trigger === 'schedule' ? 'scheduled' as const : 'manual' as const;
        const errors: string[] = [];
        const perPlatform: Record<string, { fetched: number; kept: number; added: number; updated: number; filtered_exclude: number; filtered_min_likes: number; filtered_min_reads: number; filtered_days: number; filtered_unavailable: number }> = {};
        const topicIds: string[] = [];

        // 分平台门槛过滤：抖音看点赞 1000、小红书看点赞 100、公众号看阅读 1000。
        // 旧版全局 min_likes 套所有平台是「换 500 赞也没有数据」的根因。
        const applyFilters = (items: VideoItem[], platform: string) => {
          const kept: VideoItem[] = [];
          const filtered = { filtered_exclude: 0, filtered_min_likes: 0, filtered_min_reads: 0, filtered_days: 0, filtered_unavailable: 0 };
          const seen = new Set<string>();
          const cut = r.days > 0 ? Date.now() - r.days * 864e5 : 0;
          const isWechat = platform === 'wechat' || platform === 'wechat_mp';
          const minLikes = Number(r.platform_min_likes?.[platform] ?? 0);
          const minReads = Number(r.platform_min_reads?.[platform] ?? r.platform_min_reads?.wechat ?? 0);
          for (const v of items) {
            const key = v.url || v.aweme_id;
            if (key && seen.has(key)) { stats.duplicates++; continue; }
            if (key) seen.add(key);
            // 失效/下架/违规作品直接过滤并计数，不进选题池（网关已滤一层，这里兜旧缓存/直连）
            if (v.unavailable_reason || unavailableReasonOf(v.title)) {
              stats.filtered_unavailable++; filtered.filtered_unavailable++; continue;
            }
            const hay = `${v.title ?? ''} ${v.author?.nickname ?? ''} ${(v.hashtags ?? []).join(' ')}`.toLowerCase();
            if (r.exclude.some((w) => w && hay.includes(w.toLowerCase()))) { stats.filtered_exclude++; filtered.filtered_exclude++; continue; }
            if (isWechat) {
              const reads = Number(v.stats?.reads ?? 0);
              // 阅读量上游没给（0=未取得）：不硬滤，但计数说清楚，不冒充真零
              if (minReads > 0 && reads <= 0) stats.unknown_metric++;
              else if (minReads > 0 && reads < minReads) { stats.filtered_min_reads++; filtered.filtered_min_reads++; continue; }
            } else if (minLikes > 0 && Number(v.stats?.likes ?? 0) < minLikes) {
              stats.filtered_min_likes++; filtered.filtered_min_likes++; continue;
            }
            if (cut) {
              const t = v.published_at ? new Date(v.published_at).getTime() : NaN;
              // 发布时间上游没给：不硬滤（滤光比放行更糟），但计数说清楚
              if (!Number.isFinite(t)) stats.unknown_time++;
              else if (t < cut) { stats.filtered_days++; filtered.filtered_days++; continue; }
            }
            kept.push(v);
          }
          // 排序按最新发布在前（2026-12-28 定版），每平台截断也先留最新的；
          // 同刻/无发布时间再比阅读/点赞，无发布时间排最后不冒充新作。
          const pubTs = (v: VideoItem) => { const t = v.published_at ? new Date(v.published_at).getTime() : NaN; return Number.isFinite(t) ? t : -Infinity; };
          kept.sort((a, b) => pubTs(b) - pubTs(a)
            || (isWechat
              ? Number(b.stats?.reads ?? 0) - Number(a.stats?.reads ?? 0) || Number(b.stats?.likes ?? 0) - Number(a.stats?.likes ?? 0)
              : Number(b.stats?.likes ?? 0) - Number(a.stats?.likes ?? 0)));
          return { kept, filtered };
        };

        if (mode === 'hot') {
          for (const platform of channel.supported_platforms) {
            try {
              const r2 = await this.gateway.hotContent(platform, r.per_platform, 3, { workspaceId, userId: ctx.userId, trigger: gwTrigger }, trigger === 'schedule' ? { schedule_tier: 'hot_check' } : {});
              if (r2.meta?.cached || r2.meta?.cache_hit) stats.cache_hits++; else stats.gateway_calls++;
                stats.cost_fen += Math.round(Number(r2.meta?.cost_fen ?? 0)) || 0;
              const items = toVideoItems(r2.items ?? [], 'hot_board');
              stats.fetched += items.length;
              const { kept: filteredKept, filtered } = applyFilters(items, platform);
              const kept = filteredKept.slice(0, r.per_platform);
              const up = this.upsertRealSources(workspaceId, platform, kept);
              perPlatform[platform] = { fetched: items.length, kept: kept.length, added: up.added, updated: up.updated, ...filtered };
              stats.kept += kept.length; stats.added += up.added; stats.updated += up.updated; topicIds.push(...(up.ids ?? []));
              for (const f of r2.failed ?? []) errors.push(`${platformLabel(platform as any)}：${f?.message ?? f?.code ?? '部分热词采集失败'}`);
            } catch (e) {
              if (isCollectBackoffError(e)) noteBackoff(platformLabel(platform as any), e);
              else errors.push(`${platformLabel(platform as any)}：${(e as Error).message}`);
            }
          }
        } else {
          if (mode === 'incremental') {
            // ① 热词检查：live 热词轻量探活（真抓受网关热榜缓存 TTL 限频）；
            // 失败只记 errors 不挡后面的趋势增量，词本身不入库冒充作品。
            for (const platform of channel.supported_platforms) {
              try {
                const hw = await this.gateway.hotWords(platform, 10,
                  { workspaceId, userId: ctx.userId, trigger: gwTrigger },
                  { source: null, schedule_tier: 'hot_check' });
                hotCheck.platforms++;
                hotCheck.word_count += hw.words.length;
                if (hw.cached) hotCheck.cached_count++;
                if (hw.unchanged) hotCheck.unchanged_count++;
                stats.cost_fen += Math.round(Number(hw.meta?.cost_fen ?? 0)) || 0;
                if (hw.cached || hw.unchanged) stats.cache_hits++; else stats.gateway_calls++;
              } catch (e) {
                if (isCollectBackoffError(e)) { hotCheck.backoff_count++; noteBackoff(`${platformLabel(platform as any)}热词检查`, e); }
                else errors.push(`${platformLabel(platform as any)}热词检查：${(e as Error).message}`);
              }
            }
          }
          // ② 平台 × 关键词逐个搜；每词多取一些（至少 20）再过滤，
          // 增量模式走 gxai_radar 层（source=gxai_topics），雷达 hash 未变跳过重复入库；
          // 全量 rules 定时轮走 keyword_full 层（12h 共享池），手动轮不带 tier。
          // 否则最低点赞/排除词一滤就没了，看起来像「采不到」。
          const perWord = Math.max(r.per_platform, 20);
          const tasks: Array<{ platform: string; word: string }> = [];
          for (const platform of channel.supported_platforms) {
            for (const word of words) tasks.push({ platform, word });
          }
          const byPlatform = new Map<string, VideoItem[]>();
          let cursor = 0;
          const worker = async () => {
            while (cursor < tasks.length) {
              const t = tasks[cursor++];
              try {
                const r2 = await this.gateway.search(t.platform, t.word, perWord,
                  { workspaceId, userId: ctx.userId, trigger: gwTrigger },
                  mode === 'incremental'
                    ? { source: 'gxai_topics', schedule_tier: 'gxai_radar' }
                    : trigger === 'schedule' ? { schedule_tier: 'keyword_full' } : {});
                if (r2.unchanged) stats.unchanged_calls++;
                if (mode === 'incremental' && !(r2.items ?? []).length) stats.no_match_calls++;
                if (r2.meta?.cached || r2.meta?.cache_hit || r2.unchanged) stats.cache_hits++; else stats.gateway_calls++;
                stats.cost_fen += Math.round(Number(r2.meta?.cost_fen ?? 0)) || 0;
                // radar_unchanged=true：快照未变，跳过重复入库，算检查成功
                if (!r2.unchanged) {
                  const items = toVideoItems(r2.items ?? [], 'keyword', { keyword: t.word });
                  stats.fetched += items.length;
                  byPlatform.set(t.platform, [...(byPlatform.get(t.platform) ?? []), ...items]);
                }
                for (const f of r2.failed ?? []) errors.push(`${platformLabel(t.platform as any)}「${t.word}」：${f?.message ?? f?.code ?? '采集失败'}`);
              } catch (e) {
                if (isCollectBackoffError(e)) noteBackoff(`${platformLabel(t.platform as any)}「${t.word}」`, e);
                else errors.push(`${platformLabel(t.platform as any)}「${t.word}」：${(e as Error).message}`);
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, worker));
          for (const platform of channel.supported_platforms) {
            const all = byPlatform.get(platform) ?? [];
            const { kept: filteredKept, filtered } = applyFilters(all, platform);
            const kept = filteredKept.slice(0, r.per_platform);
            const up = this.upsertRealSources(workspaceId, platform, kept);
            perPlatform[platform] = { fetched: all.length, kept: kept.length, added: up.added, updated: up.updated, ...filtered };
            stats.kept += kept.length; stats.added += up.added; stats.updated += up.updated; topicIds.push(...(up.ids ?? []));
          }
        }

        const total = this.db.get('SELECT COUNT(*) n FROM sources WHERE workspace_id=?', workspaceId)?.n ?? 0;
        const filteredTotal = stats.filtered_exclude + stats.filtered_min_likes + stats.filtered_min_reads + stats.filtered_days + stats.filtered_unavailable;
        if (mode === 'incremental' && stats.added + stats.updated === 0 && errors.length === 0) {
          // 增量检查完成但无新素材（快照未变/全被规则过滤）：这是成功不是降级，
          // 调度层据此推进 last_ok，下一轮按间隔再查，不每分钟重试。
          this.risk?.finishCollectAttempt(usageId, { ...stats, status: 'done' });
          const collectRunId = this.recordCollectRun({
            workspaceId, startedAt, mode, trigger, ...stats, degraded: false,
            channelSummary: {
              adapter: 'genesis_gateway', per_platform: perPlatform, errors, trigger,
              budget_downgraded: !!ctx.budget_downgraded, hot_check: hotCheck,
              backoff_calls: stats.backoff_calls, backoff_skips: backoffSkips, backoff_retry_after_at: backoffRetryAfterAt,
              cache_hits: stats.cache_hits, gateway_calls: stats.gateway_calls,
              unchanged_calls: stats.unchanged_calls, no_match_calls: stats.no_match_calls,
              cost_fen: stats.cost_fen, kept: stats.kept, duplicates: stats.duplicates,
              unknown_time: stats.unknown_time, unknown_metric: stats.unknown_metric,
            },
          });
          return {
            ...stats, total, rules: r, words, mode, trigger, adapter: 'genesis_gateway',
            degraded: false, no_new: true, free: true, credits: 0,
            backoff_skipped: stats.backoff_calls > 0 && stats.fetched === 0,
            backoff_skips: backoffSkips, backoff_retry_after_at: backoffRetryAfterAt,
            reason: stats.backoff_calls > 0 && stats.unchanged_calls === 0 && stats.fetched === 0
              ? '本轮命中采集退避，已跳过真打上游（不计失败），退避后下一轮再查。'
              : '本轮检查完成，暂无新素材入库。',
            per_platform: perPlatform, channel, hot_check: hotCheck,
            collect_run_id: collectRunId, topic_ids: [...new Set(topicIds)],
          };
        }
        if (stats.added + stats.updated === 0) {
          // 分清三种「没数据」：通道全挂 / 通道有返回但被规则滤光 / 通道返回 0 条。
          // 采集免费无退分；partial 仅作降级标记（jobs 层 credits=0 不退分）。
          const backoffOnly = stats.backoff_calls > 0 && errors.length === 0 && stats.fetched === 0;
          const reason = backoffOnly
            ? '本轮全部命中采集退避，已跳过真打上游（不计失败不降级），退避后下一轮再采；手动采集不受退避限制。'
            : errors.length && stats.fetched === 0
            ? `采集通道调用失败：${errors.slice(0, 3).join('；')}`
            : stats.fetched > 0
              ? `通道返回 ${stats.fetched} 条，但被规则全部过滤（失效/下架/违规 ${stats.filtered_unavailable}、排除词 ${stats.filtered_exclude}、低于分平台点赞门槛 ${stats.filtered_min_likes}、低于公众号阅读门槛 ${stats.filtered_min_reads}、超出近 ${r.days} 天 ${stats.filtered_days}）。可放宽对应平台门槛/时间范围或删减排除词后重试。`
              : '采集通道返回 0 条：关键词可能太窄，或该平台供给账号/额度未开通，请换宽一点的关键词或联系管理员检查网关采集供给。';
          this.logger.warn(`选题采集无入库(${workspaceId}, ${mode}): ${reason}`);
          this.risk?.finishCollectAttempt(usageId, { ...stats, status: backoffOnly ? 'done' : 'degraded' });
          const collectRunId = this.recordCollectRun({
            workspaceId, startedAt, mode, trigger, ...stats, degraded: !backoffOnly,
            channelSummary: {
              adapter: 'genesis_gateway', per_platform: perPlatform, errors, trigger,
              budget_downgraded: !!ctx.budget_downgraded, hot_check: hotCheck,
              backoff_calls: stats.backoff_calls, backoff_skips: backoffSkips, backoff_retry_after_at: backoffRetryAfterAt, unchanged_calls: stats.unchanged_calls,
              cache_hits: stats.cache_hits, gateway_calls: stats.gateway_calls,
              cost_fen: stats.cost_fen, kept: stats.kept, duplicates: stats.duplicates,
              unknown_time: stats.unknown_time, unknown_metric: stats.unknown_metric, no_match_calls: stats.no_match_calls, reason,
            },
          });
          return {
            ...stats, total, rules: r, words, mode, adapter: 'genesis_gateway',
            degraded: !backoffOnly, partial: !backoffOnly, free: true, credits: 0, reason, errors, per_platform: perPlatform, channel,
            backoff_skipped: backoffOnly, backoff_skips: backoffSkips, backoff_retry_after_at: backoffRetryAfterAt,
            collect_run_id: collectRunId, topic_ids: [...new Set(topicIds)],
          };
        }
        // 共享池在网关：cache_hits/gateway_calls 只记运维成本账（collect_usage_log），
        // 用户侧采集免费，不再预扣后按命中退差。
        this.risk?.finishCollectAttempt(usageId, { ...stats, status: 'done' });
        const collectRunId = this.recordCollectRun({
          workspaceId, startedAt, mode, trigger, ...stats, degraded: errors.length > 0,
          channelSummary: {
            adapter: 'genesis_gateway', per_platform: perPlatform, errors, trigger,
            budget_downgraded: !!ctx.budget_downgraded, hot_check: hotCheck,
            backoff_calls: stats.backoff_calls, backoff_skips: backoffSkips, backoff_retry_after_at: backoffRetryAfterAt, unchanged_calls: stats.unchanged_calls,
            cache_hits: stats.cache_hits, gateway_calls: stats.gateway_calls,
            cost_fen: stats.cost_fen, kept: stats.kept, duplicates: stats.duplicates,
            unknown_time: stats.unknown_time, unknown_metric: stats.unknown_metric,
          },
        });
        return {
          ...stats, total, rules: r, words, mode, adapter: 'genesis_gateway', free: true, credits: 0,
          backoff_skipped: false, backoff_skips: backoffSkips, backoff_retry_after_at: backoffRetryAfterAt,
          collect_run_id: collectRunId,
          // 有入库但部分平台/关键词失败：如实带上，不假装全成功
          ...(errors.length ? { errors } : {}),
          ...(filteredTotal ? { filtered_total: filteredTotal } : {}),
          per_platform: perPlatform, channel, topic_ids: [...new Set(topicIds)],
        };
      },
    });
    return { job_id: job.id, already_running: false, credits: 0, breakdown: q.breakdown, free: true, free_note: '采集免费，不扣积分', rules: r, words, mode, trigger, channel };
  }

  /**
   * 把 gateway 采集到的真实作品同步到选题雷达素材表（platform 为 metadream 平台键）。
   * items 是 gateway ContentItem 经 collect/gateway-item.ts 的 toVideoItems 映射后的 VideoItem。
   *
   * 命中已有行时**刷新指标**而不是整行跳过：点赞会涨、粉丝会变，
   * 一直跳过就会拿第一次采集的数字当永久结论，赞粉比和低粉判定全都停在旧值。
   * 只刷新确实回传了的字段（null 不覆盖已有的真值；0 粉丝按「没取到」处理）。
   */
  private upsertRealSources(workspaceId: string, platform: string, items: VideoItem[]) {
    let added = 0;
    let updated = 0;
    const ids: string[] = [];
    for (const v of items) {
      const url = v.url || (platform === 'douyin' && v.aweme_id ? `https://www.douyin.com/video/${v.aweme_id}` : '');
      if (!url) continue;
      const likes = numOrNull(v.stats?.likes);
      const comments = numOrNull(v.stats?.comments);
      const collects = numOrNull(v.stats?.collects);
      const shares = numOrNull(v.stats?.shares);
      // 播放/阅读 0 = 接口没给，存 NULL 不冒充真零，与粉丝同口径；
      // 文章形态旧 plays 装阅读量，迁移到 reads 并清 plays。
      const isArticle = v.form === 'rich_article'
        || ['wechat', 'wechat_mp', 'gongzhonghao', 'zhihu', 'toutiao', 'baijiahao'].includes(platform);
      const plays = isArticle ? null : posOrNull(v.stats?.plays);
      const reads = posOrNull(v.stats?.reads) ?? (isArticle ? posOrNull(v.stats?.plays) : null);
      const watch = v.stats?.watch ?? null;
      const duration = posOrNull(v.duration);
      const fans = posOrNull(v.author?.follower_count);
      const cover = v.cover_url ?? '';
      const aweme = v.aweme_id ?? '';
      const images = toAssets(v.images);
      const exists = this.db.get('SELECT * FROM sources WHERE workspace_id=? AND url=?', workspaceId, url) as any;
      // 形态不降级：新条目无视频信号时，旧行已有直链/时长/视频形态不被图文默认覆盖；
      // 只有上游明确 normal/image 类型才允许确认图文。
      const upstreamType = String(v.upstream_type ?? '').trim().toLowerCase();
      const mergedVideoUrl = strOrNull(v.video_url) ?? strOrNull(exists?.video_url);
      const mergedDuration = duration ?? posOrNull(exists?.duration);
      let form = deriveForm({
        form: v.form, kind: v.kind, platform, type: upstreamType || null,
        has_video: Boolean(mergedVideoUrl), video_url: mergedVideoUrl,
        image_count: images.length, duration_s: mergedDuration,
      });
      if (form === 'card_note' && exists?.form === 'short_video'
        && upstreamType !== 'normal' && upstreamType !== 'image') {
        form = 'short_video';
      }
      // form_probe 只在新入库（gxai 未知形态）时标；已有行保留原探明状态，
      // 不因重复采集把已确认图文重新打回待探。翻成视频/明确图文则清。
      const storedMissing = parseJson<any>(exists?.completeness_json, null)?.missing;
      const formProbe = form === 'card_note' && !mergedVideoUrl && !mergedDuration
        && upstreamType !== 'normal' && upstreamType !== 'image' && upstreamType !== 'video'
        && (exists
          ? (Array.isArray(storedMissing) && storedMissing.includes('form_probe'))
          : Boolean(v.form_probe));
      const completeness = completenessOf({
        form, body: v.body ?? strOrNull(exists?.fulltext), digest: v.digest ?? strOrNull(exists?.digest),
        cover: toAsset(cover || exists?.cover_url), images, video: toAsset(mergedVideoUrl),
        author_avatar_url: strOrNull(v.author?.avatar_url) ?? strOrNull(exists?.author_avatar_url),
        blocks: Array.isArray(v.blocks) ? v.blocks as any : null,
        form_probe: formProbe,
      });
      if (exists) {
        const keep = (next: any, prev: any) => (next === null || next === undefined ? prev : next);
        this.db.run(
          `UPDATE sources SET likes=?, fans=?, comments=?, collects=?, shares=?, plays=?, reads=?, watch=?, duration=?,
             form=?, kind=?, completeness_json=?,
             cover_url=CASE WHEN ?<>'' THEN ? ELSE cover_url END,
             aweme_id=CASE WHEN ?<>'' THEN ? ELSE aweme_id END,
             author_avatar_url=COALESCE(NULLIF(?, ''), author_avatar_url),
             author_id=COALESCE(NULLIF(?, ''), author_id),
             video_url=COALESCE(NULLIF(?, ''), video_url),
             digest=COALESCE(?, digest),
             fulltext=CASE WHEN (fulltext IS NULL OR fulltext='') AND ? IS NOT NULL THEN ? ELSE fulltext END,
             topics_json=CASE WHEN (topics_json IS NULL OR topics_json='[]') AND ?<>'[]' THEN ? ELSE topics_json END,
             blocks_json=COALESCE(blocks_json, ?)
           WHERE id=?`,
          keep(likes, exists.likes), keep(fans, exists.fans),
          keep(comments, exists.comments), keep(collects, exists.collects),
          keep(shares, exists.shares), isArticle ? null : keep(plays, exists.plays),
          keep(reads, exists.reads), keep(watch, exists.watch),
          keep(duration, exists.duration),
          form, kindOfForm(form), JSON.stringify(completeness),
          cover, cover, aweme, aweme,
          v.author?.avatar_url ?? '', v.author?.unique_id ?? '', v.video_url ?? '',
          v.digest ?? null, v.body ?? null, v.body ?? null,
          JSON.stringify(v.hashtags ?? []), JSON.stringify(v.hashtags ?? []),
          Array.isArray(v.blocks) && v.blocks.length ? JSON.stringify(v.blocks) : null,
          exists.id,
        );
        if (images.length && images.length > this.imagesOf(exists.id).length) {
          this.saveImages(images, exists.id);
        }
        // 按合并后的行重算 form/kind/completeness（含 form_probe 保留/清除）
        this.refreshCompleteness(exists.id);
        updated++;
        ids.push(String(exists.id));
        continue;
      }
      const newId = uid();
      ids.push(newId);
      this.db.run(
        `INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,form,fans,likes,comments,collects,shares,plays,reads,watch,published_at,fulltext,digest,saved,created_at,cover_url,aweme_id,duration,author_id,author_avatar_url,author_verified,video_url,topics_json,blocks_json,completeness_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        newId, workspaceId, platform, v.title || `${platformLabel(platform as any)}作品`,
        v.author?.nickname || `${platformLabel(platform as any)}用户`, url,
        kindOfForm(form), form,
        fans, likes, comments, collects, shares, plays, reads, watch,
        v.published_at ?? v.fetched_at ?? now(), v.body ?? '', v.digest ?? null, 0, now(), cover, aweme, duration,
        strOrNull(v.author?.unique_id), strOrNull(v.author?.avatar_url),
        typeof v.author_verified === 'boolean' ? (v.author_verified ? 1 : 0) : null,
        strOrNull(v.video_url), JSON.stringify(v.hashtags ?? []),
        Array.isArray(v.blocks) && v.blocks.length ? JSON.stringify(v.blocks) : null,
        JSON.stringify(completeness),
      );
      if (images.length) this.saveImages(images, newId);
      added++;
    }
    return { added, updated, ids };
  }

  private async realRows(workspaceId: string) {
    // 不再每次翻页都触发网关采集（§5.3）：真实采集只在 collect 任务里调 gateway，
    // 这里只做本地同步（演示种子 + 本工作台视频情报补素材）。
    if (this.isDemoWorkspace(workspaceId)) this.ensureSeed(workspaceId);
    try {
      this.syncFromVideoIntel(workspaceId);
    } catch (e) {
      this.logger.warn(`视频情报补素材失败(${workspaceId}): ${(e as Error).message}`);
    }
    // 门槛来自工作台规则：卡片上的「未达 1000 门槛」和数据分析的判定必须同一套数
    const rules = this.rules(workspaceId);
    // 存量失效/下架占位行不再展示（不删数据；用户收藏过的保留，由用户自己决定）
    return this.ensureSeed(workspaceId)
      .filter((r: any) => r.saved || !unavailableReasonOf(r.title))
      .map((r) => this.decorate(r, workspaceId, rules));
  }

  private ensureSeed(workspaceId: string, force = false, allowed?: Set<string>) {
    const existing = this.db.all('SELECT * FROM sources WHERE workspace_id = ?', workspaceId);
    // 假素材只是演示工作台的空白态垫片，真实账号永远不铺
    if (!this.isDemoWorkspace(workspaceId)) return existing;
    if (existing.length && !force) return existing;
    const platforms = Object.keys(SEED_TITLES).filter((p) => !allowed || allowed.has(p));
    const seedPlatforms = force ? platforms.slice(0, 2) : platforms;
    for (const p of seedPlatforms) {
      const titles = SEED_TITLES[p];
      const n = force ? 2 : titles.length;
      titles.slice(0, n).forEach((t, i) => {
        const fans = [8600, 24000, 1200, 48000, 3200][i % 5];
        const likes = [9200, 3100, 2400, 12000, 880][i % 5];
        this.db.run(
          'INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,fans,likes,published_at,fulltext,saved,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          uid(),
          workspaceId,
          p,
          t,
          ['阿May的口播间', '内容实验室', '小周在成长', 'AI 副业笔记', 'Alex'][i % 5],
          '',
          i === 3 ? 'hot' : 'work',
          fans,
          likes,
          new Date(Date.now() - (i + 1) * 864e5).toISOString(),
          '',
          0,
          now(),
        );
      });
    }
    return this.db.all('SELECT * FROM sources WHERE workspace_id = ?', workspaceId);
  }
}
