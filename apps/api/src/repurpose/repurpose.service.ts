import { BadRequestException, HttpException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  ImageStoreService, isStoredImageUrl, type ImageTransferResult,
} from '../image-store/image-store.service';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { AiService } from '../common/ai.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { PRICES } from '../common/pricing';
import { activeBenefits, assertPriceUnchanged, featurePrice, quoteForUser, singleChargeCap } from '../common/entitlements';
import { ModelRegistry } from '../models/registry.service';
import {
  normalizePlatform, platformsFor, platformLabel, normalizeArticleType,
} from '../common/catalog/catalog';
import { WorkspacesService } from '../workspaces/workspaces.service';
import type { PlatformKey } from '../common/catalog/catalog';
import { randomUUID } from 'node:crypto';
import { parseJson, toAssets } from '../content/platform-content';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const clampInt = (v: any, min: number, max: number, dflt: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
};
const str = (v: any, max = 20000) => String(v ?? '').slice(0, max);
const esc = (s: any) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * 一稿多吃重构（2026-12-25 定版规划）：
 * 一个表单壳 + 内容形态 form（card_note 图卡笔记 / rich_article 富文本长文）
 * + 平台适配器 platform（只决定约束与预览，不复制表单）。
 *
 * 数据：repurpose_outputs 早已是兼容层，真相在 content_threads.repurpose[]
 * 的 JSON 产物对象上（见 ContentRepository）。新字段 form / skill_ids /
 * text_model / image_model / status / credits / payload_json / style 直接
 * 落在产物对象上（幂等：旧产物缺字段时读取现场组装，不迁移、不改旧数据）。
 */

export type RepurposeForm = 'card_note' | 'rich_article';

const CARD_PLATFORMS: PlatformKey[] = ['xiaohongshu', 'douyin', 'kuaishou'];

/** 图卡视觉风格 token：同一套风格驱动图卡 SVG 排版与富文本预览主题。key 与前端约定固定 8 套。 */
export const CARD_STYLES: Record<string, { label: string; bg: string; ink: string; accent: string; soft: string; font: string }> = {
  minimal_hand: { label: '极简手绘', bg: '#fdfbf6', ink: '#2b2620', accent: '#c96f4a', soft: '#f3ead9', font: '"Noto Serif SC",serif' },
  fresh_nature: { label: '清新自然', bg: '#f4faf3', ink: '#21392b', accent: '#2e8b6e', soft: '#dff0e2', font: '"Noto Sans SC",sans-serif' },
  warm_story: { label: '温暖叙事', bg: '#fdf6ec', ink: '#43302a', accent: '#b3653a', soft: '#f6e3cd', font: '"Noto Serif SC",serif' },
  bold_type: { label: '醒目大字', bg: '#111111', ink: '#ffffff', accent: '#ffd23f', soft: '#2a2a2a', font: '"Noto Sans SC",sans-serif' },
  minimal_space: { label: '极简留白', bg: '#ffffff', ink: '#1c1c1e', accent: '#8a8f98', soft: '#f2f3f5', font: '"Noto Sans SC",sans-serif' },
  cute_illustration: { label: '可爱插画', bg: '#fff5f8', ink: '#5b3245', accent: '#f06595', soft: '#ffe0ec', font: '"Noto Sans SC",sans-serif' },
  retro_paper: { label: '复古纸感', bg: '#f3ead8', ink: '#3d2f23', accent: '#9a5b2e', soft: '#e7d9bd', font: '"Noto Serif SC",serif' },
  pop_color: { label: '波普撞色', bg: '#ffe93f', ink: '#16161a', accent: '#ff4d6d', soft: '#fff3b0', font: '"Noto Sans SC",sans-serif' },
};
const DEFAULT_STYLE = 'minimal_hand';

/** 平台适配器：约束是配置不是表单。加平台 = 加一条配置。 */
const ADAPTERS: Array<{
  key: PlatformKey; forms: RepurposeForm[];
  constraints: { title_max: number; caption_max: number | null; cover_ratio: string; card_ratio: string | null; card_max: number | null; tags_max: number | null };
  preview: string; publish: string;
}> = [
  { key: 'xiaohongshu', forms: ['card_note'], constraints: { title_max: 20, caption_max: 1000, cover_ratio: '3:4', card_ratio: '3:4', card_max: 18, tags_max: 10 }, preview: 'xhs_detail', publish: 'manual_handoff' },
  { key: 'douyin', forms: ['card_note'], constraints: { title_max: 30, caption_max: 1000, cover_ratio: '3:4', card_ratio: '3:4', card_max: 18, tags_max: 10 }, preview: 'generic', publish: 'manual_handoff' },
  { key: 'kuaishou', forms: ['card_note'], constraints: { title_max: 30, caption_max: 1000, cover_ratio: '3:4', card_ratio: '3:4', card_max: 18, tags_max: 10 }, preview: 'generic', publish: 'manual_handoff' },
  { key: 'wechat', forms: ['rich_article'], constraints: { title_max: 64, caption_max: 120, cover_ratio: '2.35:1', card_ratio: null, card_max: null, tags_max: null }, preview: 'wechat_article', publish: 'draft_box' },
  { key: 'zhihu', forms: ['rich_article'], constraints: { title_max: 100, caption_max: 200, cover_ratio: '16:9', card_ratio: null, card_max: null, tags_max: 5 }, preview: 'generic', publish: 'manual_handoff' },
  { key: 'toutiao', forms: ['rich_article'], constraints: { title_max: 30, caption_max: 200, cover_ratio: '16:9', card_ratio: null, card_max: null, tags_max: 5 }, preview: 'generic', publish: 'manual_handoff' },
  { key: 'baijiahao', forms: ['rich_article'], constraints: { title_max: 40, caption_max: 200, cover_ratio: '16:9', card_ratio: null, card_max: null, tags_max: 5 }, preview: 'generic', publish: 'manual_handoff' },
];

/** 本地排版档（免费）的 image_model 取值；其余非空值视为生图模型。 */
const LOCAL_IMAGE_MODELS = new Set(['', 'local', 'local_render', 'layout', 'svg', 'none', 'auto']);
const isLocalImageModel = (m: string) => LOCAL_IMAGE_MODELS.has(String(m ?? '').trim().toLowerCase());

function canonicalPlatform(v?: string): PlatformKey {
  return normalizePlatform(v ?? '');
}

/** 形态解析：显式 form 优先；否则按平台推导（兼容旧 format 入参）。 */
function resolveFormPlatform(body: any): { form: RepurposeForm; platform: PlatformKey } {
  const rawForm = String(body?.form ?? '').trim();
  if (rawForm && rawForm !== 'card_note' && rawForm !== 'rich_article') {
    throw new BadRequestException(`form 不支持：${rawForm}。可选：card_note / rich_article`);
  }
  const rawPlatform = String(body?.platform ?? body?.format ?? '').trim();
  const platform = rawPlatform
    ? canonicalPlatform(rawPlatform)
    : rawForm === 'card_note' ? 'xiaohongshu' as PlatformKey : 'wechat' as PlatformKey;
  const form = (rawForm || (CARD_PLATFORMS.includes(platform) ? 'card_note' : 'rich_article')) as RepurposeForm;
  return { form, platform };
}

/** Markdown → 富文本块。块是存储格式，Markdown 只是生成/导入格式。 */
export function parseMarkdownBlocks(md: string): any[] {
  const blocks: any[] = [];
  const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => {
    const text = para.join('\n').trim();
    para = [];
    if (text) blocks.push({ type: 'paragraph', text });
  };
  const flushList = () => {
    if (list.length) blocks.push({ type: 'list', items: list });
    list = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flushPara(); flushList(); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flushPara(); flushList(); blocks.push({ type: 'divider' }); continue; }
    const img = line.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (img) {
      flushPara(); flushList();
      blocks.push({ type: 'image', image_url: img[2], caption: img[1] ?? '', source: 'original', prompt: '', status: 'ready' });
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      flushPara(); flushList();
      // 一级标题是文章标题本身，不进正文块
      if (h[1].length > 1) blocks.push({ type: 'heading', level: h[1].length >= 3 ? 3 : 2, text: h[2].trim() });
      continue;
    }
    if (line.startsWith('> ')) { flushPara(); flushList(); blocks.push({ type: 'quote', text: line.slice(2).trim() }); continue; }
    const li = line.match(/^(?:[-*•]|\d+[.、)])\s+(.+)$/);
    if (li) { flushPara(); list.push(li[1].trim()); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}

function mdTitle(md: string, fallback: string): string {
  const m = String(md ?? '').match(/^#\s+(.+)$/m);
  return (m?.[1] ?? fallback ?? '').trim().slice(0, 100) || fallback;
}


/** 长文元信息：模型按【摘要】【封面提示词】两行输出，解析后从正文剥离；漏写走兜底合成，摘要/封面提示词不缺席。 */
function parseArticleMeta(md: string): { digest: string; cover_prompt: string; body: string } {
  let digest = ''; let cover_prompt = '';
  const body = String(md ?? '').split('\n').filter((line) => {
    const d = line.match(/^\s*【摘要】\s*(.+)$/); if (d) { digest = d[1].trim(); return false; }
    const c = line.match(/^\s*【封面提示词】\s*(.+)$/); if (c) { cover_prompt = c[1].trim(); return false; }
    return true;
  }).join('\n').trim();
  return { digest: digest.slice(0, 300), cover_prompt: cover_prompt.slice(0, 1000), body };
}
function digestFromBlocks(blocks: any[], title = ''): string {
  const parts = (blocks ?? []).filter((b) => b.type === 'paragraph' || b.type === 'quote').map((b) => String(b.text ?? '').trim()).filter(Boolean);
  let out = '';
  for (const part of parts) { out = out ? `${out}${/[。！？]$/.test(out) ? '' : '。'}${part}` : part; if (out.length >= 90) break; }
  out = out.replace(/\s+/g, ' ').slice(0, 120);
  return out.length >= 20 ? out : String(title ?? '').slice(0, 120);
}
function coverPromptFallback(title: string, digest: string, platform: string): string {
  return `${platform}封面图，横版 2.35:1：围绕「${title}」的核心画面，主体居中偏左、右侧留白给标题，${digest ? `呼应摘要意象（${digest.slice(0, 40)}），` : ''}干净高级的编辑插画风，柔和自然光，色调统一，不要出现文字、水印、logo`;
}
function sanitizeHtml(html: string): string {
  return String(html ?? '').slice(0, 500000)
    .replace(/<(script|style|iframe|object|embed|form)[\s\S]*?<\/\1>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, '$1="#"');
}

/** 把 planned 配图块均匀插入块序列（洗图逐张定位靠块，不靠清单）。 */
function insertPlannedImages(blocks: any[], count: number, captions: string[] = []): any[] {
  if (count <= 0) return blocks;
  const out = [...blocks];
  for (let i = 0; i < count; i++) {
    const caption = captions[i] ?? '';
    const block = {
      type: 'image', image_url: '', caption,
      source: 'redrawn', prompt: caption, status: 'planned',
    };
    // 均匀分布：避开首块，落在段落/标题之后
    const pos = Math.min(out.length, Math.max(1, Math.floor(((i + 1) * (out.length + 1)) / (count + 1))));
    out.splice(pos, 0, block);
  }
  return out;
}

/** 原作资产（P2 继承）：封面/图片数组/配图位置/作者/话题，后端按母稿真源解析，不信前端计数 */
export interface InheritedAssets {
  source_id: string;
  platform: string;
  form: string;
  url: string | null;
  author: string | null;
  cover_url: string | null;
  cover_original_url?: string | null;
  images: Array<{
    url: string; original_url?: string | null;
    width: number | null; height: number | null; position_ratio: number | null;
  }>;
  topics: string[];
}

/** 可继承的图片地址：外链或已转存的自有地址 */
export const isInheritableImageUrl = (url: unknown): boolean =>
  /^https?:\/\//i.test(String(url ?? '').trim()) || isStoredImageUrl(url);

/** 图卡继承序列：封面打头 + 图片数组去重保序 */
export function inheritedCardSequence(a: InheritedAssets | null): string[] {
  if (!a) return [];
  const seen = new Set<string>(); const out: string[] = [];
  for (const u of [a.cover_url, ...a.images.map((i) => i.url)]) {
    const url = String(u ?? '').trim();
    if (!isInheritableImageUrl(url) || seen.has(url)) continue;
    seen.add(url); out.push(url);
  }
  return out;
}

/** 图卡逐卡继承原图：有原图的卡 status=ready 且标 inherited，缺的留 planned 走本地排版/生图 */
export function applyInheritedCardImages(cards: any[], a: InheritedAssets | null): { cards: any[]; inherited_count: number } {
  const seq = inheritedCardSequence(a);
  const originalByUrl = new Map<string, string | null>();
  if (a?.cover_url) originalByUrl.set(a.cover_url, a.cover_original_url ?? null);
  for (const img of a?.images ?? []) originalByUrl.set(img.url, img.original_url ?? null);
  let inherited = 0;
  const out = (cards ?? []).map((c: any, i: number) => {
    const url = seq[i];
    if (!url) return { ...c, image_url: c.image_url ?? '', image_source: c.image_source ?? 'planned', status: c.status ?? 'planned' };
    inherited += 1;
    return {
      ...c, image_url: url, original_url: originalByUrl.get(url) ?? null,
      image_source: 'inherited', status: 'ready',
    };
  });
  return { cards: out, inherited_count: inherited };
}

/**
 * 长文继承配图：按原作 blocks 里的位置比例插入新块序列（位置继承，不堆文末），
 * 原作没给位置时均匀分布。返回插入后的块与实际继承张数。
 */
export function insertInheritedArticleImages(
  blocks: any[], a: InheritedAssets | null, limit: number,
): { blocks: any[]; inherited_count: number } {
  const imgs = (a?.images ?? []).filter((i) => isInheritableImageUrl(i.url)).slice(0, Math.max(0, limit));
  if (!imgs.length) return { blocks, inherited_count: 0 };
  const out = [...blocks];
  // 从后往前插，前面的下标不被顶偏
  const planned = imgs.map((img, i) => {
    const ratio = img.position_ratio != null && Number.isFinite(img.position_ratio)
      ? Math.max(0, Math.min(1, img.position_ratio))
      : (i + 1) / (imgs.length + 1);
    return { img, pos: Math.min(out.length, Math.max(1, Math.round(ratio * out.length))) };
  }).sort((x, y) => y.pos - x.pos);
  for (const { img, pos } of planned) {
    out.splice(pos, 0, {
      type: 'image', image_url: img.url, original_url: img.original_url ?? null, caption: '',
      source: 'original', image_source: 'inherited', prompt: '', status: 'ready',
      width: img.width, height: img.height,
    });
  }
  return { blocks: out, inherited_count: imgs.length };
}

/** 产物 source_ref：来源明示 + 继承/转存计数，字段全下划线、缺失 null */
export function sourceRefOf(
  a: InheritedAssets | null,
  inheritedCount: number,
  transfer?: ImageTransferResult | null,
): any {
  if (!a) return null;
  return {
    source_id: a.source_id,
    platform: a.platform,
    form: a.form,
    url: a.url,
    author: a.author,
    cover_url: a.cover_url,
    cover_original_url: a.cover_original_url ?? null,
    image_count: a.images.length,
    inherited_count: inheritedCount,
    // 继承图转存自有存储的真实计数（后端统计，不信前端；转存不扣积分）
    image_transfer: transfer ? {
      transferred_count: transfer.transferred_count,
      kept_external_count: transfer.kept_external_count,
      already_stored_count: transfer.already_stored_count,
      total_count: transfer.total_count,
    } : null,
    topics: a.topics,
  };
}

@Injectable()
export class RepurposeService {
  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly ai: AiService,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    private readonly workspaces: WorkspacesService,
    private readonly registry: ModelRegistry,
    /** 继承图转存自有存储（全局模块）；缺省时保留外链 */
    @Optional() private readonly imageStore?: ImageStoreService,
  ) {}

  /**
   * 继承封面/配图转存自有存储：生成任务内执行（报价阶段不转存），
   * 失败保留原外链不阻断生成，转存不扣积分（继承行仍 0 积分）。
   */
  private async transferInherited(
    a: InheritedAssets | null,
  ): Promise<{ assets: InheritedAssets | null; transfer: ImageTransferResult | null }> {
    if (!a || !this.imageStore) return { assets: a, transfer: null };
    const transfer = await this.imageStore.transfer([
      a.cover_url, ...a.images.map((i) => i.url),
    ]);
    const mapUrl = (url: string | null) => (url ? (transfer.map[url] ?? url) : url);
    const assets: InheritedAssets = {
      ...a,
      cover_url: mapUrl(a.cover_url),
      cover_original_url: a.cover_url && mapUrl(a.cover_url) !== a.cover_url
        ? a.cover_url : (a.cover_original_url ?? null),
      images: a.images.map((i) => ({
        ...i,
        url: mapUrl(i.url) as string,
        original_url: mapUrl(i.url) !== i.url ? i.url : (i.original_url ?? null),
      })),
    };
    return { assets, transfer };
  }

  // ---------------------------------------------------------------------------
  // 平台适配器
  // ---------------------------------------------------------------------------

  /** 工作台统一平台清单：优先 platform_config.enabledPlatforms，回落 collect_rules.platforms */
  private workspacePlatforms(workspaceId: string): PlatformKey[] {
    const row = this.db.get('SELECT platform_config, collect_rules FROM workspace_settings WHERE workspace_id = ?', workspaceId) as any;
    let pc: any = {};
    try { pc = JSON.parse(row?.platform_config || '{}'); } catch { pc = {}; }
    if (Array.isArray(pc?.enabledPlatforms)) return pc.enabledPlatforms.map((k: string) => canonicalPlatform(k));
    let collect: any = {};
    try { collect = JSON.parse(row?.collect_rules || '{}'); } catch { collect = {}; }
    return Array.isArray(collect?.platforms) ? collect.platforms.map((k: string) => canonicalPlatform(k)) : [];
  }

  /** 适配器下发：与工作台 enabledPlatforms 求交（为空不限制）。 */
  adapters(workspaceId: string) {
    const enabled = this.workspacePlatforms(workspaceId);
    return ADAPTERS
      .filter((a) => !enabled.length || enabled.includes(a.key))
      .map((a) => ({
        key: a.key,
        label: platformLabel(a.key),
        forms: a.forms,
        constraints: a.constraints,
        preview: a.preview,
        publish: a.publish,
      }));
  }

  private adapterFor(platform: PlatformKey) {
    return ADAPTERS.find((a) => a.key === platform);
  }

  /** 校验产出平台：platform ∈ enabledPlatforms ∩ surfaces('repurpose')；enabledPlatforms 为空不限制 */
  private assertPlatformAllowed(workspaceId: string, platform: PlatformKey, form?: RepurposeForm) {
    const allowedSurfaces = platformsFor('repurpose').map((p) => p.key);
    const enabled = this.workspacePlatforms(workspaceId);
    if (enabled.length && (!enabled.includes(platform) || !allowedSurfaces.includes(platform))) {
      throw new BadRequestException(`平台不支持：${platform} 不在工作台已启用的一稿多吃平台内`);
    }
    const adapter = this.adapterFor(platform);
    if (form && adapter && !adapter.forms.includes(form)) {
      throw new BadRequestException(`形态不支持：${platformLabel(platform)} 不支持 ${form === 'card_note' ? '图卡笔记' : '富文本长文'}，可选形态：${adapter.forms.join(' / ')}`);
    }
  }

  // ---------------------------------------------------------------------------
  // 产物归一（新字段 + 旧产物兼容读）
  // ---------------------------------------------------------------------------

  private legacyPayload(r: any, form: RepurposeForm): any {
    let images: any[] = [];
    try { images = JSON.parse(r.images ?? '[]'); } catch { images = []; }
    if (!Array.isArray(images)) images = [];
    if (form === 'card_note') {
      const cards = images.length
        ? images.map((c: any, i: number) => ({
            index: i + 1,
            role: i === 0 ? 'cover' : 'card',
            heading: str(c?.heading ?? c?.title ?? '', 200),
            text: str(c?.text ?? c?.caption ?? '', 2000),
            style: str(r.style ?? DEFAULT_STYLE, 60) || DEFAULT_STYLE,
            layout: str(c?.layout ?? 'top_title', 60),
            palette: str(c?.palette ?? '', 60),
            prompt: str(c?.prompt ?? '', 1000),
            image_url: str(c?.image_url ?? c?.url ?? '', 2000),
            status: c?.image_url || c?.url ? 'ready' : 'planned',
          }))
        : String(r.body ?? '').split(/\n{2,}/).filter(Boolean).map((seg: string, i: number) => {
            const [heading, ...rest] = seg.split('\n');
            return {
              index: i + 1, role: i === 0 ? 'cover' : 'card',
              heading: (heading ?? '').slice(0, 200), text: rest.join('\n').slice(0, 2000),
              style: DEFAULT_STYLE, layout: 'top_title', palette: '', prompt: '',
              image_url: '', status: 'planned',
            };
          });
      return { title: r.title ?? '', caption: '', tags: [], cards };
    }
    let blocks = parseMarkdownBlocks(r.body ?? '');
    const legacyImages = images.filter((img: any) => img && (img.caption || img.url || img.image_url));
    if (legacyImages.length && !blocks.some((b) => b.type === 'image')) {
      const withUrl = legacyImages.filter((img: any) => img.url || img.image_url);
      if (withUrl.length) {
        for (const img of withUrl) {
          blocks.push({
            type: 'image', image_url: str(img.url ?? img.image_url, 2000),
            caption: str(img.caption ?? '', 300), source: 'original', prompt: '', status: 'ready',
          });
        }
      } else {
        blocks = insertPlannedImages(blocks, legacyImages.length, legacyImages.map((img: any) => str(img.caption ?? '', 300)));
      }
    }
    const digestBlock = blocks.find((b) => b.type === 'quote') ?? blocks.find((b) => b.type === 'paragraph');
    return {
      title: r.title ?? '',
      digest: digestFromBlocks(blocks, r.title ?? ''),
      cover: { image_url: '', prompt: coverPromptFallback(r.title ?? '', digestFromBlocks(blocks, r.title ?? ''), platformLabel(canonicalPlatform(r.format))), ratio: this.adapterFor(canonicalPlatform(r.format))?.constraints.cover_ratio ?? '2.35:1' },
      blocks,
    };
  }

  /** 发布文案兜底：旧产物没有 caption 概念、或模型漏写时，用图卡大字+正文合成，发布文案不缺席 */
  private captionFromCards(cards: any[]): string {
    return (Array.isArray(cards) ? cards : [])
      .map((c: any) => [str(c?.heading ?? '', 200), str(c?.text ?? '', 2000)].filter(Boolean).join('：'))
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 1000);
  }

  private payloadOf(r: any, form: RepurposeForm): any {
    let p: any = null;
    if (r.payload_json) {
      try {
        const parsed = typeof r.payload_json === 'string' ? JSON.parse(r.payload_json) : r.payload_json;
        if (parsed && typeof parsed === 'object') p = parsed;
      } catch { /* 落回旧产物组装 */ }
    }
    if (!p) p = this.legacyPayload(r, form);
    if (form === 'card_note' && !String(p.caption ?? '').trim() && Array.isArray(p.cards) && p.cards.length) {
      p = { ...p, caption: this.captionFromCards(p.cards) };
    }
    if (form === 'rich_article' && Array.isArray(p.blocks) && p.blocks.length) {
      const digest = String(p.digest ?? '').trim().length >= 20 ? p.digest : digestFromBlocks(p.blocks, p.title ?? '');
      const prompt = String(p.cover?.prompt ?? '').trim();
      const weakPrompt = !prompt || prompt === String(p.title ?? '').trim() || /封面图，主题明确、留白给标题$/.test(prompt);
      p = { ...p, digest, cover: { image_url: '', ratio: '2.35:1', ...(p.cover ?? {}), prompt: weakPrompt ? coverPromptFallback(p.title ?? '', digest, '公众号') : prompt } };
    }
    return p;
  }

  private normalizeRow(r: any) {
    const platform = canonicalPlatform(r.platform ?? r.format ?? '');
    const form: RepurposeForm = r.form === 'card_note' || r.form === 'rich_article'
      ? r.form
      : platform === 'xiaohongshu' ? 'card_note' : 'rich_article';
    let skillIds: string[] = [];
    try {
      const v = typeof r.skill_ids === 'string' ? JSON.parse(r.skill_ids || '[]') : r.skill_ids;
      if (Array.isArray(v)) skillIds = v.map((s: any) => String(s));
    } catch { skillIds = []; }
    const payload = this.payloadOf(r, form);
    const excerptSource = form === 'card_note'
      ? (payload.caption || payload.cards?.[0]?.text || r.body || '')
      : (payload.digest || r.body || '');
    return {
      id: r.id,
      form,
      platform,
      format: platform, // 旧字段兼容
      title: r.title ?? payload.title ?? '',
      status: r.status || 'ready',
      credits: Number(r.credits ?? 0) || 0,
      skill_ids: skillIds,
      text_model: r.text_model ?? '',
      image_model: r.image_model ?? '',
      style: r.style ?? r.theme ?? '',
      source_id: r.source_id ?? '',
      content_id: r.content_id ?? '',
      revision_id: r.revision_id ?? '',
      article_type: r.article_type ?? '',
      theme: r.theme ?? '',
      created_at: r.created_at,
      excerpt: String(excerptSource).replace(/^#+\s*/gm, '').slice(0, 80),
      payload,
      body: r.body ?? '',
      images: (() => { try { return JSON.parse(r.images ?? '[]'); } catch { return []; } })(),
      error: r.error ?? '',
    };
  }

  list(workspaceId: string, query: { form?: string; platform?: string; status?: string; format?: string; limit?: string | number; offset?: string | number; content_id?: string; source_id?: string } = {}) {
    const all = this.content.listRepurpose(workspaceId, 200).map((r) => this.normalizeRow(r));
    const rawPlatform = String(query.platform ?? query.format ?? '').trim();
    const platform = rawPlatform ? canonicalPlatform(rawPlatform) : '';
    const form = String(query.form ?? '').trim();
    // 状态口径单一真源：generating / ready / failed；旧别名只做入参兼容
    const statusAlias: Record<string, string> = { running: 'generating', queued: 'generating', success: 'ready', completed: 'ready', done: 'ready' };
    const rawStatus = String(query.status ?? '').trim();
    const status = statusAlias[rawStatus] ?? rawStatus;
    const limit = clampInt(query.limit, 1, 100, 50);
    const offset = clampInt(query.offset, 0, 100000, 0);
    const contentId = String(query.content_id ?? '').trim();
    const sourceId = String(query.source_id ?? '').trim();
    return all
      // 按母稿回开产物：content_id 命中，或首个产物 id 与内容线 id 相同（解析文章首发）
      .filter((r) => !contentId || r.content_id === contentId || r.id === contentId)
      .filter((r) => !sourceId || r.source_id === sourceId)
      .filter((r) => !form || r.form === form)
      .filter((r) => !platform || r.platform === platform)
      .filter((r) => !status || r.status === status)
      .slice(offset, offset + limit)
      .map(({ payload, body, images, error, ...rest }) => rest);
  }

  detail(id: string, workspaceId?: string) {
    const r = this.content.findRepurpose(id, workspaceId);
    if (!r) throw new NotFoundException('产物不存在');
    return this.normalizeRow(r);
  }

  private mustRow(id: string, workspaceId: string) {
    const r = this.content.findRepurpose(id, workspaceId);
    if (!r) throw new NotFoundException('产物不存在');
    return r;
  }

  /** payload → 旧 body/images 投影，保证旧消费方（发布/记录）读到的仍是最新内容。 */
  private projections(form: RepurposeForm, payload: any): { body: string; images: string } {
    if (form === 'card_note') {
      const cards = Array.isArray(payload.cards) ? payload.cards : [];
      return {
        body: [payload.caption ?? '', ...cards.map((c: any) => `${c.heading ?? ''}\n${c.text ?? ''}`)]
          .filter(Boolean).join('\n\n'),
        images: JSON.stringify(cards.map((c: any) => ({
          index: c.index, heading: c.heading, text: c.text, prompt: c.prompt ?? '',
          image_url: c.image_url ?? '', url: c.image_url ?? '', status: c.status ?? 'planned',
          image_source: c.image_source ?? (c.image_url ? 'original' : 'planned'),
          style: c.style ?? '', layout: c.layout ?? '', palette: c.palette ?? '',
        }))),
      };
    }
    const blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
    const md = blocks.map((b: any) => {
      switch (b.type) {
        case 'heading': return `${'#'.repeat(b.level === 3 ? 3 : 2)} ${b.text ?? ''}`;
        case 'quote': return `> ${b.text ?? ''}`;
        case 'list': return (b.items ?? []).map((it: string, i: number) => `${i + 1}. ${it}`).join('\n');
        case 'image': return b.image_url ? `![${b.caption ?? ''}](${b.image_url})` : '';
        case 'divider': return '---';
        default: return b.text ?? '';
      }
    }).filter(Boolean).join('\n\n');
    const imageBlocks = blocks.filter((b: any) => b.type === 'image');
    return {
      body: `# ${payload.title ?? ''}\n\n${payload.digest ? `> ${payload.digest}\n\n` : ''}${md}`,
      images: JSON.stringify(imageBlocks.map((b: any, i: number) => ({
        index: i + 1, caption: b.caption ?? '', image_url: b.image_url ?? '',
        url: b.image_url ?? '', source: b.source ?? 'redrawn', status: b.status ?? 'planned',
        prompt: b.prompt ?? '',
      }))),
    };
  }

  private savePayload(id: string, workspaceId: string, form: RepurposeForm, payload: any, extra: any = {}) {
    const proj = this.projections(form, payload);
    this.content.updateRepurpose(id, workspaceId, {
      payload_json: JSON.stringify(payload),
      title: payload.title ?? extra.title ?? '',
      body: proj.body,
      images: proj.images,
      updated_at: now(),
      ...extra,
    });
  }

  // ---------------------------------------------------------------------------
  // 报价（后端重算购物车，前端只核对）
  // ---------------------------------------------------------------------------

  private parseSkillIds(body: any): string[] {
    const raw = body?.skill_ids ?? body?.skills ?? [];
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw.map((s: any) => String(s).trim()).filter(Boolean))].slice(0, 10);
  }

  private parseStyle(body: any): string {
    const style = String(body?.style ?? '').trim();
    if (!style) return DEFAULT_STYLE;
    if (!CARD_STYLES[style]) {
      throw new BadRequestException(`style 不支持：${style}。可选：${Object.keys(CARD_STYLES).join(' / ')}`);
    }
    return style;
  }

  /** 母稿原作资产真源：source_id 直达，或 content_id 经内容线 source_id 回源；工作台限定 */
  private inheritedAssets(workspaceId: string, body: any = {}, content?: any): InheritedAssets | null {
    if (!workspaceId) return null;
    let sourceId = String(body?.source_id ?? '').trim();
    if (!sourceId && content?.source_id) sourceId = String(content.source_id).trim();
    if (!sourceId && body?.content_id) {
      try {
        const c = this.content.getContent(workspaceId, String(body.content_id));
        if (c?.source_id) sourceId = String(c.source_id).trim();
      } catch { /* 报价阶段母稿未选/不存在：不继承，start 阶段再报不存在 */ }
    }
    if (!sourceId) return null;
    const src = this.db.get(
      'SELECT * FROM sources WHERE id = ? AND workspace_id = ?', sourceId, workspaceId,
    ) as any;
    if (!src) return null;
    let rows: any[];
    try {
      rows = this.db.all(
        'SELECT url, width, height, original_url FROM source_images WHERE source_id=? ORDER BY position', sourceId,
      ) as any[];
    } catch {
      rows = this.db.all(
        'SELECT url, width, height FROM source_images WHERE source_id=? ORDER BY position', sourceId,
      ) as any[];
    }
    const blocks = parseJson<any[]>(src.blocks_json, []);
    const ratioByUrl = new Map<string, number>();
    if (Array.isArray(blocks) && blocks.length > 1) {
      blocks.forEach((b: any, i: number) => {
        const u = String(b?.asset?.url ?? b?.image_url ?? '').trim();
        if (b?.type === 'image' && u) ratioByUrl.set(u, i / (blocks.length - 1));
      });
    }
    let images = toAssets(
      rows.map((r) => ({ url: r.url, width: r.width, height: r.height, original_url: r.original_url })), 'platform',
    ).map((a) => ({
      url: a.url, original_url: a.original_url ?? null,
      width: a.width, height: a.height, position_ratio: ratioByUrl.get(a.url) ?? null,
    }));
    if (!images.length && Array.isArray(blocks)) {
      images = blocks.filter((b: any) => b?.type === 'image')
        .map((b: any) => String(b?.asset?.url ?? b?.image_url ?? '').trim())
        .filter((u: string) => isInheritableImageUrl(u))
        .map((u: string) => ({
          url: u, original_url: null, width: null, height: null,
          position_ratio: ratioByUrl.get(u) ?? null,
        }));
    }
    const cover = String(src.cover_url ?? '').trim();
    return {
      source_id: sourceId,
      platform: String(src.platform ?? 'other'),
      form: String(src.form ?? ''),
      url: String(src.url ?? '').trim() || null,
      author: String(src.author ?? '').trim() || null,
      cover_url: isInheritableImageUrl(cover) ? cover : (images[0]?.url ?? null),
      cover_original_url: String(src.cover_original_url ?? '').trim() || null,
      images,
      topics: parseJson<string[]>(src.topics_json, []),
    };
  }

  /**
   * 购物车：base（deep_article 正文）+ skill 逐行（现免费也要出行）
   * + 逐卡/逐图行（本地排版档 0 积分明示；生图模型按张计价）
   * + 文本模型倍率（成稿页口径：所选模型 multiplierForModel，非法 400；
   *   未选走 repurpose 路由）+ 单次封顶。报价与 start 扣费同源。
   */
  quoteFor(body: any = {}) {
    const workspaceId = String(body?.workspaceId ?? body?.workspace_id ?? '');
    const { form, platform } = resolveFormPlatform(body);
    if (workspaceId) this.assertPlatformAllowed(workspaceId, platform, form);
    const skillIds = this.parseSkillIds(body);
    const style = body?.style ? this.parseStyle(body) : DEFAULT_STYLE;
    const textModel = String(body?.text_model ?? '').trim();
    const imageModel = String(body?.image_model ?? '').trim(); // 旧 body.model 是图卡生图三件套，不再作生图模型解释，走本地排版档
    const cards = clampInt(body?.cards ?? body?.card_count, 1, 18, 6); // cards 为契约字段，card_count 兼容旧前端
    const images = clampInt(body?.images, 0, 12, form === 'rich_article' ? 3 : 0);

    // 文本模型倍率：与成稿页一致，所选模型非法直接 400，不静默回落
    const picked = textModel && textModel !== 'auto' && textModel !== 'default' ? textModel : '';
    const m = picked
      ? this.registry.multiplierForModel(picked, workspaceId)
      : this.registry.multiplierFor('repurpose', workspaceId, 'text');
    if (picked && !(m as any).valid) throw new BadRequestException((m as any).reason ?? '所选文本模型不可用');

    const owner = this.billing.ownerOfWorkspace(workspaceId);
    const base = quoteForUser(this.db as any, owner, 'deep_article', { images: 0, skills: skillIds }, {
      scene: 'repurpose',
      modelExternalId: m.modelKey || null,
      registryMultiplier: m.multiplier,
    });

    // 逐卡 / 逐图行：本地排版免费明示；生图模型按 image 单价 × 张数 × 生图倍率。
    // P2 继承：原作图片覆盖的张数后端按母稿真源扣减，不重复扣生图费（前端计数不作依据）。
    const localImage = isLocalImageModel(imageModel);
    const unitCount = form === 'card_note' ? cards : images;
    const inherited = this.inheritedAssets(workspaceId, body);
    const inheritedCount = form === 'card_note'
      ? Math.min(unitCount, inheritedCardSequence(inherited).length)
      : Math.min(unitCount, inherited?.images.length ?? 0);
    const chargeableCount = Math.max(0, unitCount - inheritedCount);
    const imgUnit = featurePrice(this.db as any, owner, 'image', activeBenefits(this.db as any, owner)).effective_price ?? PRICES.image;
    const imgMultiplier = localImage ? 0 : this.registry.multiplierFor('repurpose', workspaceId, 'image').multiplier;
    const imgCredits = localImage ? 0 : Math.round(imgUnit * chargeableCount * imgMultiplier);
    const imgLine = {
      type: 'addon' as const,
      key: form === 'card_note' ? 'addon:cards' : 'addon:images',
      label: form === 'card_note' ? `图卡出图 × ${chargeableCount}` : `配图 × ${chargeableCount}`,
      unit_price: localImage ? 0 : imgUnit,
      quantity: chargeableCount,
      unit: '张',
      credits: imgCredits,
      mode: 'per_unit',
      note: localImage
        ? (form === 'card_note' ? '本地排版渲染，免费' : '本地排版图/待洗图，免费档')
        : `生图模型 ${imageModel} 按张计费`,
    };
    const inheritedLine = inheritedCount > 0 ? {
      type: 'addon' as const,
      key: 'addon:inherited_images',
      label: `继承原作图片 × ${inheritedCount}`,
      unit_price: 0,
      quantity: inheritedCount,
      unit: '张',
      credits: 0,
      mode: 'per_unit',
      note: '原作封面/配图直接继承，不重复扣生图费',
    } : null;

    let credits = base.credits + imgCredits;
    // base 报价自带的配图行（images=0）与本页图卡/配图行重复，过滤后只留本页一行
    const baseLines = (base.line_items ?? []).filter((l: any) => !/^(动态配图|图卡出图)/.test(String(l?.label ?? '')));
    const lineItems: any[] = [...baseLines, ...(inheritedLine ? [inheritedLine] : []), imgLine];
    // 单次封顶在合并后统一结算（base 内部已封顶一次，这里对总价再封）
    const cap = singleChargeCap(this.db as any);
    let capOffset = 0;
    if (cap > 0 && credits > cap) {
      capOffset = credits - cap;
      lineItems.push({
        type: 'cap', key: 'single_charge_cap', label: `单次封顶 ${cap} 积分`,
        unit_price: null, quantity: 1, unit: '', credits: -capOffset,
        note: `已封顶，原价 ${credits} 积分`,
      });
      credits = cap;
    }
    const breakdown = lineItems
      .filter((l) => !l.display_only)
      .map((l) => ({ label: l.note && l.type !== 'base' ? `${l.label}（${l.note}）` : l.label, credits: l.credits }));
    const snapshot = {
      ...base.snapshot,
      inherited_count: inheritedCount,
      chargeable_image_count: chargeableCount,
      credits,
      breakdown,
      line_items: lineItems,
      cap_credits: cap,
      cap_offset: (base.cap_offset ?? 0) + capOffset,
      capped: !!base.capped || capOffset > 0,
    };
    return {
      ...base,
      credits,
      breakdown,
      line_items: lineItems,
      cap_credits: cap,
      cap_offset: snapshot.cap_offset,
      capped: snapshot.capped,
      snapshot,
      form,
      platform,
      style,
      skill_ids: skillIds,
      text_model: picked,
      image_model: imageModel,
      cards,
      images,
      inherited: inherited ? {
        source_id: inherited.source_id,
        cover_url: inherited.cover_url,
        image_count: inherited.images.length,
        inherited_count: inheritedCount,
        chargeable_count: chargeableCount,
      } : null,
    };
  }

  // ---------------------------------------------------------------------------
  // 生成（文案段真调文本模型；模型未配置明示报错不假成功，失败走 jobs 退分）
  // ---------------------------------------------------------------------------

  async start(workspaceId: string, body: any) {
    // 母稿两种来源：已确认稿件 content_id，或解析保存的文章 source_id
    const sourceId = String(body?.source_id ?? '').trim();
    const contentId = String(body?.content_id ?? '').trim();
    let content: any;
    if (sourceId) {
      const src = this.db.get('SELECT * FROM sources WHERE id = ? AND workspace_id = ?', sourceId, workspaceId) as any;
      if (!src) throw new NotFoundException('解析保存的文章不存在');
      const fulltext = String(src.fulltext ?? '').trim();
      if (!fulltext) throw new BadRequestException('这篇还没有正文，先在解析管理重新解析并保存');
      content = { id: '', title: src.title ?? '未命名文章', body: fulltext, revision: '' };
    } else {
      content = this.content.getContent(workspaceId, contentId);
      if (!content) throw new NotFoundException('母稿不存在');
      // 流水线内容线可能只有标题、正文在解析源里：空 body 回源取全文，别拿标题硬生成
      if (!String(content.body ?? '').trim() && content.source_id) {
        const src = this.db.get('SELECT * FROM sources WHERE id = ? AND workspace_id = ?', content.source_id, workspaceId) as any;
        const fulltext = String(src?.fulltext ?? '').trim();
        if (fulltext) content = { ...content, body: fulltext };
      }
      if (!String(content.body ?? '').trim()) throw new BadRequestException('母稿还没有正文，先在成稿页补正文或重新解析保存，未生成、未扣费');
    }
    const { form, platform } = resolveFormPlatform(body);
    this.assertPlatformAllowed(workspaceId, platform, form);
    const style = this.parseStyle(body);
    const layout = str(body?.layout ?? 'top_title', 60) || 'top_title';
    const palette = str(body?.palette ?? '', 60);
    const skillIds = this.parseSkillIds(body);
    const textModel = String(body?.text_model ?? '').trim();
    const imageModel = String(body?.image_model ?? '').trim(); // 旧 body.model 是图卡生图三件套，不再作生图模型解释，走本地排版档
    const cards = clampInt(body?.cards ?? body?.card_count, 1, 18, 6); // cards 为契约字段，card_count 兼容旧前端
    const images = clampInt(body?.images, 0, 12, form === 'rich_article' ? 3 : 0);
    const articleType = normalizeArticleType(body?.article_type);
    const requirements = str(body?.requirements ?? '', 2000);

    // 生图通道未接通：选了生图模型就明示，不收出图费也不假装出图。
    // 本地排版档（image_model 为空/local）免费，render-cards 出图。
    if (!isLocalImageModel(imageModel)) {
      throw new HttpException(
        `生图模型 ${imageModel} 的出图通道尚未接通，未扣费。请改用本地排版档（image_model 留空或 local，免费出图），或生成后在配图处逐张处理`,
        501,
      );
    }
    // 文本模型未配置：扣费前明示，不进任务、不扣分
    const picked = textModel && textModel !== 'auto' && textModel !== 'default' ? textModel : '';
    const resolved = picked
      ? this.registry.resolveExplicit(picked, workspaceId)
      : this.registry.resolveRoute('repurpose', workspaceId, 'text');
    if (!resolved.row) {
      throw new BadRequestException(
        `文本模型未配置${resolved.degradedReason ? `（${resolved.degradedReason}）` : ''}，未生成、未扣费。请先在模型中心配置文本模型或选择可用模型`,
      );
    }

    const inherited = this.inheritedAssets(workspaceId, body, content);
    const q = this.quoteFor({ ...body, form, platform, workspaceId });
    assertPriceUnchanged(body?.expected_credits, q.credits);
    const idem = String(body?.idempotency_key ?? '').trim().slice(0, 80);
    if (idem && this.billing.alreadyCharged(idem, workspaceId)) {
      throw new BadRequestException('该请求已提交，请勿重复点击');
    }
    const outId = uid();
    const label = `${platformLabel(platform)}${form === 'card_note' ? '图卡笔记' : '富文本长文'}`;
    this.billing.charge('deep_article', label, q.credits, idem || outId, workspaceId, undefined, q.snapshot);

    const emptyPayload = form === 'card_note'
      ? { title: content.title ?? '', caption: '', tags: [], cards: [], source_ref: sourceRefOf(inherited, 0) }
      : {
          title: content.title ?? '', digest: '',
          cover: { image_url: inherited?.cover_url ?? '', source: inherited?.cover_url ? 'inherited' : '', prompt: '', ratio: this.adapterFor(platform)?.constraints.cover_ratio ?? '2.35:1' },
          blocks: [],
          source_ref: sourceRefOf(inherited, 0),
        };
    // 写动作自动加入素材库：直达 source_id，或经 content 回源的原作 source_id
    this.content.markSourceSaved(workspaceId, sourceId || String(content?.source_id ?? ''));
    // 先落 generating 占位：记录页立刻能看到状态，失败也留痕（status=failed）
    this.content.insertRepurpose({
      id: outId, workspace_id: workspaceId, content_id: contentId, source_id: sourceId,
      revision_id: body?.revision_id ?? content.revision ?? '1',
      format: platform, platform, form, title: content.title ?? '',
      body: '', images: '[]', theme: body?.theme ?? '', style,
      article_type: form === 'card_note' ? 'cards' : articleType,
      skill_ids: JSON.stringify(skillIds), text_model: picked, image_model: imageModel,
      status: 'generating', credits: q.credits,
      payload_json: JSON.stringify(emptyPayload), created_at: now(),
    });

    let jobId = '';
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'deep_article',
      label,
      credits: q.credits,
      payload: { form, platform, contentId, sourceId, outputId: outId, cards, images, style },
      run: async () => {
        try {
          // 继承封面/配图转存自有存储（报价不转存、转存不扣费、失败保留外链）
          const { assets: inheritedStored, transfer: inheritedTransfer } =
            await this.transferInherited(inherited);
          let payload: any;
          if (form === 'card_note') {
            const out = await this.ai.repurposeCards(content.title, content.body, {
              count: cards, skillIds, workspaceId, textModel: picked,
              requirements, platformLabel: platformLabel(platform),
            });
            const mapped = out.cards.map((c: any, i: number) => ({
              index: i + 1,
              role: i === 0 ? 'cover' : 'card',
              heading: c.heading,
              text: c.text,
              style, layout, palette,
              prompt: c.prompt ?? '',
              image_url: '',
              image_source: 'planned',
              status: 'planned',
            }));
            const applied = applyInheritedCardImages(mapped, inheritedStored);
            payload = {
              title: out.title || content.title,
              caption: out.caption,
              tags: out.tags?.length ? out.tags : (inheritedStored?.topics ?? []),
              cards: applied.cards,
              source_ref: sourceRefOf(inheritedStored, applied.inherited_count, inheritedTransfer),
            };
          } else {
            const md = await this.ai.rewriteArticle(content.title, content.body, {
              articleType, requirements, workspaceId, skillIds,
              textModel: picked, platformLabel: platformLabel(platform),
            });
            const meta = parseArticleMeta(md);
            let blocks = parseMarkdownBlocks(meta.body);
            if (!blocks.length) throw new Error('文本模型返回内容为空或无法解析为正文块，未生成');
            const title = mdTitle(meta.body, content.title);
            const digest = meta.digest.length >= 20 ? meta.digest.slice(0, 120) : digestFromBlocks(blocks, title);
            // P2：原作配图按原位置继承，剩余张数才走 planned（本地排版/洗图）
            const applied = insertInheritedArticleImages(blocks, inheritedStored, images); 
            blocks = insertPlannedImages(
              applied.blocks,
              Math.max(0, images - applied.inherited_count),
              blocks.filter((b) => b.type === 'heading').map((b) => `配图：${b.text}，与本节内容呼应的编辑插画，干净留白，不要文字水印`),
            );
            payload = {
              title,
              digest,
              html: '',
              cover: {
                image_url: inheritedStored?.cover_url ?? '',
                original_url: inheritedStored?.cover_original_url ?? null,
                source: inheritedStored?.cover_url ? 'inherited' : '',
                prompt: meta.cover_prompt || coverPromptFallback(title, digest, platformLabel(platform)),
                ratio: this.adapterFor(platform)?.constraints.cover_ratio ?? '2.35:1',
              },
              blocks,
              source_ref: sourceRefOf(inheritedStored, applied.inherited_count, inheritedTransfer),
            };
          }
          // 执行期间被取消：cancel 已退分，产物不能再落 ready（否则退分后白拿产物）；记录页以 failed+已取消明示
          if (jobId) {
            const j = this.db.get('SELECT status FROM jobs WHERE id = ?', jobId) as any;
            if (j?.status === 'cancelled') {
              this.content.updateRepurpose(outId, workspaceId, {
                status: 'failed', error: '已取消，积分已退回', updated_at: now(),
              });
              return { output_id: outId, form, platform, cancelled: true };
            }
          }
          this.savePayload(outId, workspaceId, form, payload, { status: 'ready', error: '' });
          return { output_id: outId, form, platform };
        } catch (e: any) {
          // 失败落库明示；抛回 jobs 层统一退分
          try {
            this.content.updateRepurpose(outId, workspaceId, {
              status: 'failed', error: str(e?.message ?? e, 500), updated_at: now(),
            });
          } catch { /* 落库失败不掩盖原始错误 */ }
          throw e;
        }
      },
    });
    jobId = job.id;
    return {
      job_id: job.id,
      output_id: outId,
      id: outId,
      form,
      platform,
      status: 'generating',
      credits: q.credits,
      breakdown: q.breakdown,
      line_items: q.line_items,
    };
  }

  // ---------------------------------------------------------------------------
  // 编辑保存 / 删除 / 主题（旧接口保留）
  // ---------------------------------------------------------------------------

  private validatePayload(form: RepurposeForm, raw: any, defaultStyle = DEFAULT_STYLE): any {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('payload 必须是对象');
    }
    if (form === 'card_note') {
      if (!Array.isArray(raw.cards)) throw new BadRequestException('payload.cards 必须是数组');
      if (raw.cards.length > 18) throw new BadRequestException('图卡最多 18 张');
      const cards = raw.cards.map((c: any, i: number) => {
        if (!c || typeof c !== 'object') throw new BadRequestException(`cards[${i}] 必须是对象`);
        const style = String(c.style ?? defaultStyle).trim() || defaultStyle;
        if (!CARD_STYLES[style]) throw new BadRequestException(`cards[${i}].style 不支持：${style}`);
        return {
          index: i + 1,
          role: i === 0 ? 'cover' : 'card',
          heading: str(c.heading ?? '', 200),
          text: str(c.text ?? '', 2000),
          style,
          layout: str(c.layout ?? 'top_title', 60),
          palette: str(c.palette ?? '', 60),
          prompt: str(c.prompt ?? '', 1000),
          image_url: str(c.image_url ?? '', 2000000),
          image_source: ['inherited', 'original', 'rendered', 'generated', 'uploaded', 'planned'].includes(c.image_source)
            ? c.image_source : (c.image_url ? 'original' : 'planned'),
          status: ['planned', 'generating', 'ready', 'failed'].includes(c.status) ? c.status : (c.image_url ? 'ready' : 'planned'),
        };
      });
      return {
        title: str(raw.title ?? '', 200),
        caption: str(raw.caption ?? '', 2000),
        tags: Array.isArray(raw.tags) ? raw.tags.map((t: any) => str(t, 50)).filter(Boolean).slice(0, 20) : [],
        cards,
        source_ref: raw.source_ref && typeof raw.source_ref === 'object' ? raw.source_ref : null,
      };
    }
    if (!Array.isArray(raw.blocks)) throw new BadRequestException('payload.blocks 必须是数组');
    if (raw.blocks.length > 300) throw new BadRequestException('正文块过多（最多 300）');
    const types = ['heading', 'paragraph', 'quote', 'list', 'image', 'divider'];
    const blocks = raw.blocks.map((b: any, i: number) => {
      if (!b || typeof b !== 'object' || !types.includes(b.type)) {
        throw new BadRequestException(`blocks[${i}].type 不支持：${b?.type}。可选：${types.join(' / ')}`);
      }
      switch (b.type) {
        case 'heading': return { type: 'heading', level: b.level === 3 ? 3 : 2, text: str(b.text ?? '', 300) };
        case 'paragraph': return { type: 'paragraph', text: str(b.text ?? '', 10000) };
        case 'quote': return { type: 'quote', text: str(b.text ?? '', 2000) };
        case 'list': return { type: 'list', items: Array.isArray(b.items) ? b.items.map((it: any) => str(it, 500)).slice(0, 50) : [] };
        case 'image': return {
          type: 'image',
          image_url: str(b.image_url ?? '', 2000000),
          caption: str(b.caption ?? '', 300),
          source: ['original', 'redrawn', 'generated', 'uploaded'].includes(b.source) ? b.source : 'redrawn',
          image_source: ['inherited', 'original', 'rendered', 'generated', 'uploaded', 'planned'].includes(b.image_source)
            ? b.image_source : (b.source === 'original' && b.image_url ? 'inherited' : 'planned'),
          prompt: str(b.prompt ?? '', 1000),
          status: ['planned', 'generating', 'ready', 'failed'].includes(b.status) ? b.status : (b.image_url ? 'ready' : 'planned'),
        };
        default: return { type: 'divider' };
      }
    });
    const cover = raw.cover && typeof raw.cover === 'object' ? raw.cover : {};
    return {
      title: str(raw.title ?? '', 200),
      digest: str(raw.digest ?? '', 500),
      html: sanitizeHtml(str(raw.html ?? '', 500000)),
      cover: {
        image_url: str(cover.image_url ?? '', 2000000),
        source: ['inherited', 'original', 'generated', 'uploaded'].includes(cover.source) ? cover.source : '',
        prompt: str(cover.prompt ?? '', 1000),
        ratio: str(cover.ratio ?? '2.35:1', 20),
      },
      blocks,
      source_ref: raw.source_ref && typeof raw.source_ref === 'object' ? raw.source_ref : null,
    };
  }

  update(id: string, workspaceId: string, body: any = {}) {
    const row = this.mustRow(id, workspaceId);
    const cur = this.normalizeRow(row);
    const extra: any = {};
    if (body?.style !== undefined) extra.style = this.parseStyle(body);
    if (body?.theme !== undefined) extra.theme = str(body.theme, 60);
    if (body?.payload !== undefined) {
      const payload = this.validatePayload(cur.form, body.payload, CARD_STYLES[cur.style] ? cur.style : DEFAULT_STYLE);
      if (body?.title !== undefined) payload.title = str(body.title, 200);
      if (!payload.title) payload.title = cur.title;
      this.savePayload(id, workspaceId, cur.form, payload, extra);
    } else {
      if (body?.title !== undefined) extra.title = str(body.title, 200);
      if (Object.keys(extra).length) {
        this.content.updateRepurpose(id, workspaceId, { ...extra, updated_at: now() });
      }
    }
    return this.detail(id, workspaceId);
  }

  remove(id: string, workspaceId: string) {
    this.mustRow(id, workspaceId);
    const ok = this.content.deleteRepurpose(id, workspaceId);
    if (!ok) throw new NotFoundException('产物不存在');
    return { ok: true, id };
  }

  saveTheme(id: string, theme: string, workspaceId?: string) {
    const row = workspaceId ? this.mustRow(id, workspaceId) : this.content.findRepurpose(id);
    if (!row) throw new NotFoundException('产物不存在');
    this.content.updateRepurpose(id, workspaceId ?? row.workspace_id, { theme, updated_at: now() });
    return this.detail(id, workspaceId);
  }

  // ---------------------------------------------------------------------------
  // 本地排版渲染出图（SVG，文字由排版画，免费）
  // ---------------------------------------------------------------------------

  private wrapText(text: string, maxChars: number, maxLines: number): string[] {
    const lines: string[] = [];
    for (const seg of String(text ?? '').split('\n')) {
      let rest = seg.trim();
      while (rest.length > maxChars && lines.length < maxLines) {
        lines.push(rest.slice(0, maxChars));
        rest = rest.slice(maxChars);
      }
      if (rest && lines.length < maxLines) lines.push(rest);
      if (lines.length >= maxLines) break;
    }
    return lines.slice(0, maxLines);
  }

  private cardSvg(card: any, styleKey: string, layout: string, palette: string, total: number): string {
    const t = CARD_STYLES[styleKey] ?? CARD_STYLES[DEFAULT_STYLE];
    const paletteMap: Record<string, string> = { light: '#8a8f98', dark: '#111111', vivid: '#ff4d6d' };
    const accent = /^#[0-9a-fA-F]{6}$/.test(palette) ? palette : (paletteMap[palette] ?? t.accent);
    const W = 1080; const H = 1440;
    const isCover = card.role === 'cover' || card.index === 1;
    const headingSize = isCover ? 96 : 64;
    const headingLines = this.wrapText(card.heading ?? '', isCover ? 8 : 12, isCover ? 4 : 3);
    const textLines = this.wrapText(card.text ?? '', 20, isCover ? 4 : 12);
    const center = isCover || ['cover_center', 'center', 'big_title', 'quote'].includes(layout); // 前端版式 classic/list 走顶部标题，big_title/quote 走居中
    const x = center ? W / 2 : 96;
    const anchor = center ? 'middle' : 'start';
    const headingY = center ? 460 : 300;
    const textY = headingY + headingLines.length * (headingSize + 24) + 90;
    const headingSvg = headingLines.map((line, i) =>
      `<text x="${x}" y="${headingY + i * (headingSize + 24)}" font-size="${headingSize}" font-weight="700" fill="${t.ink}" text-anchor="${anchor}" font-family='${t.font}'>${esc(line)}</text>`,
    ).join('');
    const textSvg = textLines.map((line, i) =>
      `<text x="${x}" y="${textY + i * 64}" font-size="42" fill="${t.ink}" opacity="0.88" text-anchor="${anchor}" font-family='${t.font}'>${esc(line)}</text>`,
    ).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
      + `<rect width="${W}" height="${H}" fill="${t.bg}"/>`
      + `<rect x="0" y="0" width="${W}" height="18" fill="${accent}"/>`
      + `<circle cx="${W - 150}" cy="190" r="110" fill="${t.soft}"/>`
      + `<rect x="${center ? W / 2 - 60 : 96}" y="${headingY - headingSize - 70}" width="120" height="12" rx="6" fill="${accent}"/>`
      + headingSvg + textSvg
      + `<text x="${W - 96}" y="${H - 80}" font-size="34" fill="${t.ink}" opacity="0.45" text-anchor="end" font-family='${t.font}'>${card.index} / ${total}</text>`
      + `</svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  }

  renderCards(id: string, workspaceId: string, body: any = {}) {
    const row = this.mustRow(id, workspaceId);
    const cur = this.normalizeRow(row);
    if (cur.form !== 'card_note') throw new BadRequestException('只有图卡笔记可以本地排版出图');
    const style = body?.style ? this.parseStyle(body) : (CARD_STYLES[cur.style] ? cur.style : DEFAULT_STYLE);
    const layout = str(body?.layout ?? '', 60);
    const palette = str(body?.palette ?? '', 60);
    const payload = cur.payload;
    let keptInherited = 0;
    const cards = (payload.cards ?? []).map((c: any) => {
      const cardLayout = layout || c.layout || 'top_title';
      const cardPalette = palette || c.palette || '';
      // 继承的原图不被本地排版覆盖（P2：原图优先，缺失才渲染）
      if (['inherited', 'original'].includes(c.image_source) && isInheritableImageUrl(c.image_url)) {
        keptInherited += 1;
        return { ...c, style, layout: cardLayout, palette: cardPalette, status: 'ready' };
      }
      return {
        ...c,
        style,
        layout: cardLayout,
        palette: cardPalette,
        image_url: this.cardSvg(c, style, cardLayout, cardPalette, payload.cards.length),
        image_source: 'rendered',
        status: 'ready',
      };
    });
    // 本地排版免费：不扣分，换风格重排也不收费
    this.savePayload(id, workspaceId, 'card_note', { ...payload, cards }, { style, status: 'ready' });
    return {
      ...this.detail(id, workspaceId), credits_charged: 0,
      notice: keptInherited ? `已保留继承原图 ${keptInherited} 张，其余本地排版渲染，免费` : '本地排版渲染出图，免费',
    };
  }

  // ---------------------------------------------------------------------------
  // 洗图四档（逐图：保留 / 重绘 / 生成 / 上传）
  // ---------------------------------------------------------------------------

  blockImage(id: string, workspaceId: string, indexRaw: string, body: any = {}) {
    const row = this.mustRow(id, workspaceId);
    const cur = this.normalizeRow(row);
    if (cur.form !== 'rich_article') throw new BadRequestException('只有富文本长文有配图块');
    const action = String(body?.action ?? '').trim();
    if (!['keep', 'redraw', 'generate', 'upload'].includes(action)) {
      throw new BadRequestException(`action 不支持：${action}。可选：keep / redraw / generate / upload`);
    }
    const payload = cur.payload;
    const isCover = String(indexRaw) === 'cover';
    const index = isCover ? -1 : Math.floor(Number(indexRaw));
    let target: any;
    if (isCover) {
      target = payload.cover ?? { image_url: '', prompt: '', ratio: '2.35:1' };
    } else {
      if (!Number.isFinite(index) || index < 0 || index >= (payload.blocks?.length ?? 0)) {
        throw new BadRequestException(`配图块下标越界：${indexRaw}`);
      }
      target = payload.blocks[index];
      if (target.type !== 'image') throw new BadRequestException(`blocks[${index}] 不是配图块`);
    }

    let notice = '';
    let creditsCharged = 0;
    if (action === 'keep' || action === 'upload') {
      const url = str(body?.image_url ?? target.image_url ?? '', 2000000);
      if (!url) throw new BadRequestException(action === 'keep' ? '保留原图需要 image_url' : '上传替换需要 image_url');
      target.image_url = url;
      if (!isCover) {
        target.source = action === 'keep' ? 'original' : 'uploaded';
        target.status = 'ready';
        if (body?.prompt !== undefined) target.prompt = str(body.prompt, 1000);
      }
      notice = action === 'keep' ? '已保留原图（请确认有权使用），免费' : '已上传替换，免费';
    } else {
      // redraw / generate：生图通道未接通时明示 501 不假成功、不扣费；
      // 本地排版图是 generate 的免费档，需显式 mode=local_render。
      const wantsLocal = body?.local === true || String(body?.mode ?? '') === 'local_render';
      if (!wantsLocal) {
        throw new HttpException(
          '生图通道尚未接通，未扣费、未换图。可改用本地排版图免费档（mode=local_render），或保留原图/上传替换',
          501,
        );
      }
      const style = body?.style ? this.parseStyle(body) : (CARD_STYLES[cur.style] ? cur.style : DEFAULT_STYLE);
      const heading = str(body?.prompt ?? target.prompt ?? target.caption ?? payload.title ?? '配图', 60);
      const svgCard = {
        index: isCover ? 1 : index + 1, role: isCover ? 'cover' : 'card',
        heading, text: str(target.caption ?? '', 200),
      };
      target.image_url = this.cardSvg(svgCard, style, 'cover_center', '', 1);
      if (!isCover) {
        target.source = 'generated';
        target.status = 'ready';
        target.prompt = str(body?.prompt ?? target.prompt ?? '', 1000);
      }
      notice = '本地排版图（免费档），未调用生图模型、不扣积分';
    }

    if (isCover) payload.cover = target;
    else payload.blocks[index] = target;
    this.savePayload(id, workspaceId, 'rich_article', payload);
    return { ...this.detail(id, workspaceId), credits_charged: creditsCharged, notice };
  }

  // ---------------------------------------------------------------------------
  // 预览 / 富文本导出 HTML（逐块内联样式）
  // ---------------------------------------------------------------------------

  renderHtml(id: string, theme?: string, workspaceId?: string) {
    const out = this.detail(id, workspaceId);
    const styleKey = theme && CARD_STYLES[theme] ? theme
      : CARD_STYLES[out.style] ? out.style : DEFAULT_STYLE;
    const t = CARD_STYLES[styleKey];
    const payload = out.payload;
    let inner = '';
    if (out.form === 'card_note') {
      const cards = (payload.cards ?? []).map((c: any) => c.image_url
        ? `<figure style="margin:0 0 16px"><img src="${esc(c.image_url)}" alt="${esc(c.heading)}" style="width:100%;border-radius:12px;display:block"/><figcaption style="font-size:12px;color:#888;margin-top:6px">${esc(c.heading)}</figcaption></figure>`
        : `<section style="background:${t.soft};border-radius:12px;padding:28px 22px;margin:0 0 16px"><h2 style="margin:0 0 10px;font-size:22px;color:${t.ink}">${esc(c.heading)}</h2><p style="margin:0;color:${t.ink}">${esc(c.text)}</p><p style="margin:12px 0 0;font-size:12px;color:#999">未出图（${esc(c.status ?? 'planned')}）</p></section>`,
      ).join('\n');
      const tags = (payload.tags ?? []).map((tag: string) => `<span style="color:${t.accent};margin-right:8px">#${esc(String(tag).replace(/^#/, ''))}</span>`).join('');
      inner = `<h1 style="font-size:24px;line-height:1.4;margin:0 0 12px;color:${t.ink}">${esc(payload.title || out.title)}</h1>`
        + (payload.caption ? `<p style="margin:0 0 16px;white-space:pre-wrap">${esc(payload.caption)}</p>` : '')
        + (tags ? `<p style="margin:0 0 20px">${tags}</p>` : '')
        + cards;
    } else {
      const cover = payload.cover?.image_url
        ? `<figure style="margin:0 0 20px"><img src="${esc(payload.cover.image_url)}" alt="封面" style="width:100%;border-radius:8px;display:block"/></figure>`
        : '';
      const blocks = (payload.blocks ?? []).map((b: any) => {
        switch (b.type) {
          case 'heading':
            return b.level === 3
              ? `<h3 style="font-size:17px;margin:26px 0 8px;color:${t.ink}">${esc(b.text)}</h3>`
              : `<h2 style="font-size:19px;margin:32px 0 10px;padding-left:10px;border-left:4px solid ${t.accent};color:${t.accent}">${esc(b.text)}</h2>`;
          case 'quote':
            return `<blockquote style="margin:20px 0;padding:12px 16px;background:${t.soft};border-left:3px solid ${t.accent};color:#555">${esc(b.text)}</blockquote>`;
          case 'list':
            return `<ol style="margin:0 0 16px;padding-left:22px">${(b.items ?? []).map((it: string) => `<li style="margin:0 0 8px">${esc(it)}</li>`).join('')}</ol>`;
          case 'image':
            return b.image_url
              ? `<figure style="margin:20px 0;text-align:center"><img src="${esc(b.image_url)}" alt="${esc(b.caption ?? '')}" style="max-width:100%;border-radius:8px;display:block;margin:0 auto"/>${b.caption ? `<figcaption style="font-size:12px;color:#888;margin-top:6px">${esc(b.caption)}</figcaption>` : ''}</figure>`
              : `<figure style="margin:20px 0;text-align:center;background:${t.soft};border-radius:8px;padding:36px 16px"><figcaption style="font-size:13px;color:#888">配图待处理：${esc(b.caption || b.prompt || '未命名配图')}（${esc(b.status ?? 'planned')}）</figcaption></figure>`;
          case 'divider':
            return `<hr style="border:none;border-top:1px solid #e5e0d8;margin:28px 0"/>`;
          default:
            return `<p style="margin:0 0 16px;white-space:pre-wrap">${esc(b.text)}</p>`;
        }
      }).join('\n');
      const richBody = String(payload.html ?? '').trim()
        ? sanitizeHtml(payload.html)
            .replace(/<h2(?=[ >])/g, `<h2 style="font-size:19px;margin:32px 0 10px;padding-left:10px;border-left:4px solid ${t.accent};color:${t.accent}"`)
            .replace(/<h3(?=[ >])/g, `<h3 style="font-size:17px;margin:26px 0 8px;color:${t.ink}"`)
            .replace(/<p(?=[ >])/g, '<p style="margin:0 0 16px"')
            .replace(/<blockquote(?=[ >])/g, `<blockquote style="margin:20px 0;padding:12px 16px;background:${t.soft};border-left:3px solid ${t.accent};color:#555"`)
            .replace(/<img(?=[ >])/g, '<img style="max-width:100%;border-radius:8px;display:block;margin:20px auto"')
        : blocks;
      inner = cover
        + `<h1 style="font-size:26px;line-height:1.4;margin:0 0 12px;color:${t.ink}">${esc(payload.title || out.title)}</h1>`
        + (payload.digest ? `<p style="margin:0 0 20px;color:#777;font-size:14px">${esc(payload.digest)}</p>` : '')
        + richBody;
    }
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(out.title)}</title></head>`
      + `<body style="margin:0;background:${t.bg};font-family:${t.font};color:#2b2b2b;line-height:1.9;font-size:16px">`
      + `<article style="max-width:720px;margin:0 auto;padding:32px 20px 64px;background:#fff">${inner}</article></body></html>`;
  }
}
