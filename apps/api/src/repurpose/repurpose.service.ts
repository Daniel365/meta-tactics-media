import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { AiService } from '../common/ai.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { quote, isMember, scaleQuote } from '../common/pricing';
import { ModelRegistry } from '../models/registry.service';
import {
  SCENE_CONFIG, allowedModelsForScene, modelAllowsRatioFor, modelAllowsResolutionFor, resolveModelDef,
  normalizePlatform, platformsFor, platformLabel, normalizeArticleType, repurposeFormatLabel,
} from '../common/catalog/catalog';
import { WorkspacesService } from '../workspaces/workspaces.service';
import type { ModelKey, PlatformKey, RatioKey, ResolutionKey } from '../common/catalog/catalog';
import { randomUUID } from 'node:crypto';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

const THEMES = ['classic_blue', 'book_purple', 'fresh_green', 'warm_magazine', 'minimal_black_gold'];

/** 存量兼容：读取时经 catalog 归一（xhs → xiaohongshu），新写入一律稳定 key。 */
function canonicalFormat(format?: string): PlatformKey {
  return normalizePlatform(format ?? '');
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
  ) {}

  private member() {
    const bal = this.billing.balance();
    return isMember({ sku: bal.member_sku, expires_at: bal.member_expires_at });
  }

  list(workspaceId: string, format?: string) {
    // 没传 format 时不筛选（normalizePlatform('') 会回落 'other'，会把全部产物滤空）
    const canonical = String(format ?? '').trim() ? canonicalFormat(format) : '';
    const all = this.content.listRepurpose(workspaceId, 200);
    const rows = canonical ? all.filter((r) => canonicalFormat(r.format) === canonical).slice(0, 50) : all.slice(0, 50);
    return rows.map((r) => ({
      id: r.id,
      content_id: r.content_id,
      source_id: r.source_id ?? '',
      revision_id: r.revision_id,
      format: canonicalFormat(r.format),
      title: r.title,
      article_type: r.article_type,
      theme: r.theme,
      images: JSON.parse(r.images ?? '[]'),
      created_at: r.created_at,
      excerpt: (r.body ?? '').slice(0, 80),
    }));
  }

  detail(id: string, workspaceId?: string) {
    const r = this.content.findRepurpose(id, workspaceId);
    if (!r) throw new NotFoundException('产物不存在');
    return {
      id: r.id,
      content_id: r.content_id,
      source_id: r.source_id ?? '',
      revision_id: r.revision_id,
      format: canonicalFormat(r.format),
      title: r.title,
      body: r.body,
      images: JSON.parse(r.images ?? '[]'),
      theme: r.theme,
      article_type: r.article_type,
      created_at: r.created_at,
    };
  }

  /** 工作台统一平台清单：优先 platform_config.enabledPlatforms，回落 collect_rules.platforms */
  private workspacePlatforms(workspaceId: string): PlatformKey[] {
    const row = this.db.get('SELECT platform_config, collect_rules FROM workspace_settings WHERE workspace_id = ?', workspaceId) as any;
    let pc: any = {};
    try { pc = JSON.parse(row?.platform_config || '{}'); } catch { pc = {}; }
    if (Array.isArray(pc?.enabledPlatforms)) return pc.enabledPlatforms.map((k: string) => canonicalFormat(k));
    let collect: any = {};
    try { collect = JSON.parse(row?.collect_rules || '{}'); } catch { collect = {}; }
    return Array.isArray(collect?.platforms) ? collect.platforms.map((k: string) => canonicalFormat(k)) : [];
  }

  /** 校验产出平台：format ∈ enabledPlatforms ∩ surfaces('repurpose')；enabledPlatforms 为空不限制 */
  private assertFormatAllowed(workspaceId: string, format: PlatformKey) {
    const allowedSurfaces = platformsFor('repurpose').map((p) => p.key);
    const enabled = this.workspacePlatforms(workspaceId);
    if (!enabled.length) return;
    if (!enabled.includes(format) || !allowedSurfaces.includes(format)) {
      throw new BadRequestException(`平台不支持：format ${format} 不在工作台已启用的一稿多吃平台内`);
    }
  }

  /**
   * 解析/校验即梦三件套。仅 xiaohongshu 图卡生效；其余 format 原样返回缺省值，不校验。
   */
  private resolveImageOptions(workspaceId: string, format: PlatformKey, body: { ratio?: string; ratios?: string[]; resolution?: string; model?: string }) {
    // 有效场景 = 目录全集 ∩ 工作台 platform_config.scene 收窄；缺省取工作台默认值
    const scene = this.workspaces.effectiveScene(workspaceId, 'image');
    const defaults = scene.defaults;
    const fallback = { ratio: defaults.ratio as RatioKey, resolution: defaults.resolution as ResolutionKey, model: defaults.model as ModelKey };
    if (format !== 'xiaohongshu') return fallback;
    const requestedRatio = body.ratio ?? (Array.isArray(body.ratios) && body.ratios.length ? body.ratios[0] : undefined);
    const rawRatio = requestedRatio === undefined || requestedRatio === null || String(requestedRatio).trim() === ''
      ? fallback.ratio
      : String(requestedRatio).trim();
    const ratio = rawRatio as RatioKey;
    if (!scene.ratios.includes(ratio)) {
      throw new BadRequestException(`ratio 不支持：${rawRatio}。可选：${scene.ratios.join(' / ')}`);
    }
    const rawResolution = body.resolution === undefined || body.resolution === null || String(body.resolution).trim() === ''
      ? fallback.resolution
      : String(body.resolution).trim().toLowerCase();
    const resolution = rawResolution as ResolutionKey;
    const imageResolutions = scene.resolutions.image ?? [];
    if (!imageResolutions.includes(resolution)) {
      throw new BadRequestException(`resolution 不支持：${rawResolution}。可选：${imageResolutions.join(' / ')}`);
    }
    const rawModel = body.model === undefined || body.model === null || String(body.model).trim() === ''
      ? fallback.model
      : String(body.model).trim();
    const modelKey = rawModel as ModelKey;
    const customModels = this.workspaces.getCustomModels(workspaceId);
    const allowedModels = scene.models;
    if (!allowedModels.includes(modelKey)) {
      throw new BadRequestException(`model 不支持：${rawModel}。可选：${allowedModels.join(' / ')}`);
    }
    const modelDef = resolveModelDef(modelKey, customModels);
    if (!modelDef) throw new BadRequestException(`model 不支持：${rawModel}`);
    if (!modelAllowsRatioFor(modelDef, ratio, 'image')) {
      throw new BadRequestException(`ratio 不支持：模型 ${modelDef.label} 不支持比例 ${ratio}`);
    }
    if (!modelAllowsResolutionFor(modelDef, resolution, 'image')) {
      throw new BadRequestException(`resolution 不支持：模型 ${modelDef.label} 不支持清晰度 ${resolution}`);
    }
    return { ratio, resolution, model: modelKey };
  }

  /**
   * 倍率口径：小红书图卡走 image（生图模型），其余走 text（长文模型）。
   * 这正是 repurpose 需要两条独立路由的原因——同一个环节、两种产出、两套成本。
   */
  private withMultiplier(q: ReturnType<typeof quote>, workspaceId: string, kind: 'text' | 'image') {
    if (!workspaceId) return q;
    const m = this.registry.multiplierFor('repurpose', workspaceId, kind);
    return scaleQuote(q, m.multiplier, m.mode === 'bridge' ? '本机 Agent' : m.mode === 'byok' ? '自带 Key' : '');
  }

  quoteFor(body: { format: string; images?: number; cards?: number; ratio?: string; ratios?: string[]; resolution?: string; model?: string; workspaceId?: string }) {
    const ws = body?.workspaceId ?? '';
    if (body?.format !== undefined) {
      const format = canonicalFormat(body.format);
      if (body.workspaceId) this.assertFormatAllowed(body.workspaceId, format);
      if (format === 'xiaohongshu') {
        this.resolveImageOptions(ws, format, body);
        return this.withMultiplier(quote('deep_article', { images: 0 }, this.member()), ws, 'image');
      }
    }
    if (canonicalFormat(body.format) === 'xiaohongshu') {
      return this.withMultiplier(quote('deep_article', { images: 0 }, this.member()), ws, 'image');
    }
    return this.withMultiplier(quote('deep_article', { images: body.images ?? 3 }, this.member()), ws, 'text');
  }

  async start(workspaceId: string, body: any) {
    // 母稿两种来源：已确认稿件 content_id，或解析保存的文章 source_id（sources.saved=1）。
    // 解析文章保存进选题池/素材，不先转成稿也能直接在一稿多吃改写。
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
    }
    const motherRef = sourceId || contentId;
    const format = canonicalFormat(body.format);
    this.assertFormatAllowed(workspaceId, format);
    const imageOptions = this.resolveImageOptions(workspaceId, format, body);
    const payload = { ...body, format, ratio: imageOptions.ratio, resolution: imageOptions.resolution, model: imageOptions.model };
    if (Array.isArray(body.ratios)) payload.ratios = body.ratios;
    const q = this.quoteFor({ ...payload, workspaceId });
    const label = repurposeFormatLabel(format);
    this.billing.charge(
      'deep_article',
      label,
      q.credits,
      motherRef,
      workspaceId,
    );
    const outId = uid();
    const articleType = normalizeArticleType(body.article_type);
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'deep_article',
      label,
      credits: q.credits,
      payload,
      run: async () => {
        if (format === 'xiaohongshu') {
          const cards = await this.ai.xhsCards(content.title, content.body, body.cards ?? 6);
          const stamped = cards.map((c: any) => ({
            ...c,
            ratio: imageOptions.ratio,
            resolution: imageOptions.resolution,
            model: imageOptions.model,
          }));
          this.content.insertRepurpose({
            id: outId, workspace_id: workspaceId, content_id: contentId, source_id: sourceId,
            revision_id: body.revision_id ?? content.revision ?? '1',
            format: 'xiaohongshu', title: content.title,
            body: cards.map((c) => `${c.heading}\n${c.text}`).join('\n\n'),
            images: JSON.stringify(stamped),
            theme: body.theme ?? THEMES[1], article_type: 'cards', created_at: now(),
          });
        } else {
          const md = format === 'wechat'
            ? await this.ai.longArticle(content.title, content.body, articleType, body.requirements ?? '', workspaceId)
            : await this.ai.platformArticle(content.title, content.body, label, articleType, body.requirements ?? '', workspaceId);
          const images = Array.from({ length: Math.max(0, Math.min(6, body.images ?? 3)) }, (_, i) => ({
            index: i + 1,
            caption: ['开篇示意图', '流程三步图', '对比表', '案例截图', '清单卡', '结尾金句'][i] ?? `配图 ${i + 1}`,
            local: i === 0,
          }));
          this.content.insertRepurpose({
            id: outId, workspace_id: workspaceId, content_id: contentId, source_id: sourceId,
            revision_id: body.revision_id ?? content.revision ?? '1',
            format, title: content.title, body: md, images: JSON.stringify(images),
            theme: body.theme ?? 'classic_blue', article_type: articleType, created_at: now(),
          });
        }
        return { output_id: outId };
      },
    });
    return {
      job_id: job.id,
      output_id: outId,
      credits: q.credits,
      breakdown: q.breakdown,
      ratio: imageOptions.ratio,
      resolution: imageOptions.resolution,
      model: imageOptions.model,
    };
  }

  saveTheme(id: string, theme: string, workspaceId?: string) {
    this.detail(id, workspaceId);
    this.content.updateRepurposeTheme(id, workspaceId, theme);
    return this.detail(id, workspaceId);
  }

  /** 排版 HTML：5 套主题 */
  renderHtml(id: string, theme?: string, workspaceId?: string) {
    const out = this.detail(id, workspaceId);
    const t = theme ?? out.theme ?? 'classic_blue';
    const palettes: Record<string, { accent: string; bg: string; font: string }> = {
      classic_blue: { accent: '#1f5f9e', bg: '#f7fafd', font: '"Noto Serif SC",serif' },
      book_purple: { accent: '#843d60', bg: '#fbf7f9', font: '"Noto Serif SC",serif' },
      fresh_green: { accent: '#287457', bg: '#f6fbf8', font: '"Noto Sans SC",sans-serif' },
      warm_magazine: { accent: '#b3653a', bg: '#fdf8f2', font: '"Noto Serif SC",serif' },
      minimal_black_gold: { accent: '#1b1824', bg: '#faf9f7', font: '"Noto Sans SC",sans-serif' },
    };
    const p = palettes[t] ?? palettes.classic_blue;
    const body = (out.body ?? '')
      .split(/\n{2,}/)
      .map((block) => {
        const line = block.trim();
        if (!line) return '';
        if (line.startsWith('# ')) return `<h1>${line.slice(2)}</h1>`;
        if (line.startsWith('## ')) return `<h2>${line.slice(3)}</h2>`;
        if (line.startsWith('> ')) return `<blockquote>${line.slice(2)}</blockquote>`;
        if (/^\d+\.\s/.test(line)) return `<p class="li">${line}</p>`;
        return `<p>${line}</p>`;
      })
      .join('\n');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${out.title}</title>
<style>
body{margin:0;background:${p.bg};font-family:${p.font};color:#2b2b2b;line-height:1.9;font-size:16px}
article{max-width:720px;margin:0 auto;padding:32px 20px 64px;background:#fff}
h1{font-size:26px;line-height:1.4;margin:0 0 12px;color:${p.accent}}
h2{font-size:19px;margin:32px 0 10px;padding-left:10px;border-left:4px solid ${p.accent};color:${p.accent}}
p{margin:0 0 16px}
blockquote{margin:20px 0;padding:12px 16px;background:${p.bg};border-left:3px solid ${p.accent};color:#555}
.li{margin:0 0 8px;padding-left:4px}
figure{margin:20px 0;text-align:center}
figcaption{font-size:12px;color:#888}
</style></head><body><article>${body}</article></body></html>`;
  }
}
