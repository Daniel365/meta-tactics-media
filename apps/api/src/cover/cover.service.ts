import { BadRequestException, InternalServerErrorException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { AiService } from '../common/ai.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { assertPriceUnchanged, quoteForUser } from '../common/entitlements';
import { ModelRegistry } from '../models/registry.service';
import {
  SCENE_CONFIG, modelAllowsRatioFor, modelAllowsResolutionFor, resolutionLabel, resolveModelDef,
  type ModelKey, type RatioKey, type ResolutionKey,
} from '../common/catalog/catalog';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { PublishService } from '../publish/publish.service';
import { coverHash, coverSubtitle, renderCoverPng, type CoverVariant } from '../publish/cover.renderer';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/** 粗剥 markdown，让封面副标题读起来是纯文本 */
function plainText(md: string): string {
  return String(md ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, ' ')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class CoverService {
  private readonly logger = new Logger(CoverService.name);

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly ai: AiService,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    private readonly workspaces: WorkspacesService,
    private readonly registry: ModelRegistry,
    private readonly publishSvc: PublishService,
  ) {}

  /** 封面产物落盘目录与发布模块共用：data/publish/<ws>/，走同一签名媒体路由 */
  private coverDir(workspaceId: string) {
    return path.resolve(__dirname, '../../data/publish', workspaceId);
  }

  private storedOk(workspaceId: string, file: string): boolean {
    const safe = path.basename(String(file ?? ''));
    if (!safe || safe !== file || !/^[A-Za-z0-9_.-]+$/.test(safe)) return false;
    try {
      const f = path.join(this.coverDir(workspaceId), safe);
      return fs.existsSync(f) && fs.statSync(f).isFile() && fs.statSync(f).size > 0;
    } catch {
      return false;
    }
  }

  /** 下载封面原图：只允许本工作台封面目录内的已落盘文件（与 list 共用 storedOk 校验） */
  resolveDownload(workspaceId: string, file: string): { file: string; name: string; contentType: string } {
    const safe = path.basename(String(file ?? ''));
    if (!this.storedOk(workspaceId, safe) || safe !== file) {
      throw new NotFoundException('封面图片不存在或已被清理，请重新生成');
    }
    const ext = path.extname(safe).toLowerCase();
    const contentType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
      : ext === '.webp' ? 'image/webp' : 'image/png';
    return { file: path.join(this.coverDir(workspaceId), safe), name: safe, contentType };
  }

  list(workspaceId: string, origin?: string, contentId?: string) {
    // 带 contentId 时只返回这条内容线的封面（按生成批次 run 展开）；不带时沿用全工作台列表
    const rows = this.content.listCovers(workspaceId, 30, contentId);
    const out: any[] = [];
    for (const r of rows) {
      const payload = JSON.parse(r.payload || '{}');
      const images = JSON.parse(r.images ?? '[]');
      for (const img of images) {
        const hasFile = typeof img.file === 'string' && this.storedOk(workspaceId, img.file);
        const url = hasFile ? this.publishSvc.mediaUrl(workspaceId, img.file, origin) : (img.url ?? '');
        const rel = hasFile ? this.publishSvc.mediaPath(workspaceId, img.file) : '';
        out.push({
          id: `${r.run_id ?? r.id}-${img.index}`,
          project_id: r.id,
          run_id: r.run_id ?? r.id,
          content_id: r.content_id || undefined,
          status: r.status || undefined,
          error: r.error || undefined,
          title: img.title ?? payload.title ?? '封面标题',
          ratio: img.ratio ?? SCENE_CONFIG.cover.defaults.ratio,
          caption: img.caption ?? '',
          focus: payload.focus ?? '',
          portrait: payload.portrait ?? '',
          resolution: img.resolution ?? payload.resolution ?? '',
          model: img.model ?? payload.model ?? '',
          url,
          path: rel,
          // 下载走带附件响应头的接口（B7），不依赖跨源 <a download>
          download_path: hasFile
            ? `/api/workspaces/${workspaceId}/video-covers/download/${encodeURIComponent(img.file)}`
            : '',
          placeholder: !url,
          created_at: r.created_at,
        });
      }
    }
    return out;
  }

  async titles(body: { text?: string; skills?: string[]; workspace_id?: string; count?: number }) {
    const picked = Array.isArray(body.skills)
      ? body.skills.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
      : [];
    const titles = await this.ai.coverTitles(
      body.text ?? '',
      picked,
      String(body.workspace_id ?? ''),
      Number(body.count) || 5,
    );
    return { titles, count: titles.length, actualCount: titles.length, requestedCount: Number(body.count) || 5 };
  }

  quoteFor(workspaceId = '', body: any = {}) {
    // 扣分表 + 权益求值 + 旗舰档位系数；倍率跟 cover 环节生图模型走，
    // 用自带/桥接模型时不扣平台积分。报价与 start 扣分同源。
    const m = this.registry.multiplierFor('cover', workspaceId, 'image');
    const owner = this.billing.ownerOfWorkspace(workspaceId);
    return quoteForUser(this.db, owner, 'video_cover', {
      skills: Array.isArray(body?.skills) ? body.skills : [],
      addons: [
        ...(Array.isArray(body?.addons) ? body.addons : []),
        ...(String(body?.resolution ?? '').toLowerCase().includes('1080') ? ['resolution_1080p'] : []),
      ],
    }, {
      scene: 'cover',
      modelExternalId: m.modelKey || null,
      registryMultiplier: m.multiplier,
    });
  }

  start(workspaceId: string, body: any, origin?: string) {
    // 有效场景 = 目录全集 ∩ 工作台 platform_config.scene 收窄；缺省取工作台默认值
    const coverScene = this.workspaces.effectiveScene(workspaceId, 'cover');
    const defaultRatio = coverScene.defaults.ratio;
    const requestedRatios: string[] = Array.isArray(body?.ratios) && body.ratios.length
      ? body.ratios.map((r: any) => String(r))
      : body?.ratio !== undefined && body?.ratio !== null && String(body.ratio).trim() !== ''
        ? [String(body.ratio)]
        : [defaultRatio];
    for (const r of requestedRatios) {
      if (!coverScene.ratios.includes(r as RatioKey)) {
        throw new BadRequestException(`这个画幅暂未开放，请改选 ${coverScene.ratios.join(' / ')}`);
      }
    }
    const ratios = requestedRatios as RatioKey[];
    const rawResolution = body?.resolution === undefined || body?.resolution === null || String(body.resolution).trim() === ''
      ? coverScene.defaults.resolution
      : String(body.resolution).trim().toLowerCase();
    const resolution = rawResolution as ResolutionKey;
    const coverResolutions = [
      ...(coverScene.resolutions.video ?? []),
      ...(coverScene.resolutions.image ?? []),
    ];
    if (!coverResolutions.includes(resolution)) {
      const labels = Array.from(new Set(coverResolutions)).map((r) => resolutionLabel(r));
      throw new BadRequestException(`这个清晰度暂未开放，请改选 ${labels.join(' / ')}`);
    }
    const rawModel = body?.model === undefined || body?.model === null || String(body.model).trim() === ''
      ? coverScene.defaults.model
      : String(body.model).trim();
    const modelKey = rawModel as ModelKey;
    const customModels = this.workspaces.getCustomModels(workspaceId);
    const allowedModels = coverScene.models;
    if (!allowedModels.includes(modelKey)) {
      throw new BadRequestException('所选模型暂不可用于封面，请重新选择出图模型');
    }
    const modelDef = resolveModelDef(modelKey, customModels);
    if (!modelDef) throw new BadRequestException('所选模型暂不可用于封面，请重新选择出图模型');
    for (const ratio of ratios) {
      if (!modelAllowsRatioFor(modelDef, ratio, 'cover')) {
        const allowed = coverScene.ratios.filter((r) => modelAllowsRatioFor(modelDef, r, 'cover'));
        throw new BadRequestException(
          `当前模型不支持 ${ratio} 画幅，请改选 ${allowed.join(' / ')}，或先切换出图模型`,
        );
      }
    }
    if (!modelAllowsResolutionFor(modelDef, resolution, 'cover')) {
      const allowed = Array.from(new Set(coverResolutions))
        .filter((r) => modelAllowsResolutionFor(modelDef, r, 'cover'));
      throw new BadRequestException(
        `当前模型不支持 ${resolutionLabel(resolution)} 清晰度，请改选 ${allowed.map((r) => resolutionLabel(r)).join(' / ')}，或先切换出图模型`,
      );
    }
    const normalizedBody = {
      ...body,
      ratios,
      resolution,
      model: modelKey,
    };
    const q = this.quoteFor(workspaceId, normalizedBody);
    assertPriceUnchanged(body?.expected_credits, q.credits);
    const idem = String(body?.idempotency_key ?? '').trim().slice(0, 80);
    if (idem && this.billing.alreadyCharged(idem, workspaceId)) {
      throw new BadRequestException('该请求已提交，请勿重复点击');
    }
    this.billing.charge('video_cover', '视频封面生图', q.credits, idem, workspaceId, undefined, q.snapshot);
    const id = uid();
    const contentId = String(body?.content_id ?? body?.source_id ?? '').trim();
    // 先落 queued 中间态并挂到内容线，让 pipeline 立刻显示 running、ProgressCenter 挂得上
    this.content.insertCover({
      id, workspace_id: workspaceId, content_id: contentId,
      payload: JSON.stringify(normalizedBody), images: '[]',
      status: 'queued', created_at: now(),
    });
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'cover',
      label: '视频封面',
      credits: q.credits,
      payload: { title: body.title, contentId, sourceId: body.source_id, resolution, model: modelKey, ratios },
      run: () => {
        this.content.updateCover(workspaceId, id, { status: 'running' });
        try {
        // 本地渲染：每个比例一张 PNG（深色「大字压边」/ 浅色「纸张」交替），与发布封面同一套字体与排版
        const title = String(body.title ?? '').trim() || '封面标题';
        const subtitle = coverSubtitle(plainText(body.script ?? ''), 40, title);
        const dir = this.coverDir(workspaceId);
        fs.mkdirSync(dir, { recursive: true });
        const images = ratios.map((r, i) => {
          const variant: CoverVariant = i % 2 === 0 ? 'dark' : 'paper';
          const input = { title, subtitle, ratio: r, variant };
          const stored = `cover_${coverHash(input)}.png`;
          const target = path.join(dir, stored);
          let size = 0;
          let width = 0;
          let height = 0;
          try {
            let rendered: { width: number; height: number; png: Buffer } | null = null;
            if (!fs.existsSync(target) || fs.statSync(target).size <= 0) {
              rendered = renderCoverPng(input);
              fs.writeFileSync(target, rendered.png);
            }
            size = fs.statSync(target).size;
            if (rendered) {
              width = rendered.width;
              height = rendered.height;
            }
          } catch (e: any) {
            this.logger.error(`cover render failed: ${e?.message ?? e}`);
            throw new InternalServerErrorException(`封面渲染失败：${e?.message ?? '未知错误'}`);
          }
          return {
            index: i + 1,
            ratio: r,
            resolution,
            model: modelKey,
            url: '',
            file: stored,
            width,
            height,
            size,
            title,
            caption: variant === 'dark' ? '深色背景 + 大字压边' : '浅色纸张 + 大字标题',
            placeholder: false,
          };
        });
        // 落库只存文件名，出参再签匿名直链（签名有有效期，展示时由 list() 重新签）
        this.content.updateCover(workspaceId, id, {
          status: 'success',
          payload: normalizedBody,
          images,
          job_id: job?.id,
        });
        return {
          project_id: id,
          images: images.map((img) => ({ ...img, url: this.publishSvc.mediaUrl(workspaceId, img.file, origin) })),
        };
        } catch (e: any) {
          // 失败也要落库，让 pipeline 显示 failed + blocker（jobs 层仍按异常标 failed）
          this.content.updateCover(workspaceId, id, { status: 'failed', error: String(e?.message ?? e) });
          throw e;
        }
      },
    });
    return { job_id: job.id, project_id: id, credits: q.credits, breakdown: q.breakdown };
  }

  portraits(workspaceId: string) {
    return [];
  }
}
