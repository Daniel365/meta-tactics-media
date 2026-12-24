import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import {
  SCENE_CONFIG, RATIOS, allowedModelsForScene, modelAllowsRatioFor, modelAllowsResolutionFor, resolveModelDef, resolutionLabel,
  type ModelKey, type RatioKey, type ResolutionKey,
} from '../common/catalog/catalog';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { TtsService } from '../tts/tts.service';
import { DigitalHumanService } from '../digital-human/digital-human.service';
import { AiService } from '../common/ai.service';
import { ModelRegistry } from '../models/registry.service';
import { parseKinds } from '../common/catalog/model-kinds';
import { spawn, type ChildProcess } from 'node:child_process';
import { BillingService } from '../billing/billing.service';
import { runtimeConfigNumber, runtimeConfigString } from '../config-center/runtime-config';
import {
  assetAccess, assertPriceUnchanged, estimateDigitalMinutes, estimateTtsChars, quoteForUser, resolveTier,
} from '../common/entitlements';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { DomainEventsService } from '../common/domain-events';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderWithOpenFilm, probeOpenFilm } from './openfilm/renderer';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

export interface CreateProductionDto {
  script: string;
  title?: string;
  ratio?: RatioKey;
  /** 清晰度（即梦口径）：'auto' | '480p' | '720p' | '1080p'，缺省 'auto' */
  resolution?: ResolutionKey;
  /** 视频模型：SEEDANCE_VIDEO_MODELS，缺省 'seedance-2-5' */
  model?: ModelKey;
  voice?: string;
  /** 数字人形象 id；有值 = 画面走数字人驱动，空 = 走原来的渐变文稿画面 */
  avatar_id?: string;
  source_id?: string;
  /** 来源类型：topic=选题 / content=成稿 / writing=成稿页直发 / sentence=一句话成片 */
  source_type?: string;
  /** 成稿 ID（与 source_type=content|writing 搭配） */
  content_id?: string;
  /** 选题 ID（与 source_type=topic 搭配） */
  topic_id?: string;
  /** 成片环节勾选的技能 id；注入到断句模型的 system，并透传给渲染层 */
  skills?: string[];
  /** 渲染路线：'openfilm' = 可编辑 film 工程 + MP4 + timeline.json；缺省走 legacy */
  render_mode?: 'legacy' | 'openfilm';
  /**
   * 是否烧录字幕，缺省 true（原行为）。显式 false = 画面不烧字幕、也不提供字幕轨/.srt。
   * 数字人路径暂不支持关闭（驱动侧无此参数），传 avatar_id + subtitles:false 会被拒绝；
   * openfilm 路径暂不支持关闭，false 时自动回落 legacy 并在结果 warnings 里说明。
   */
  subtitles?: boolean;
  /** 增值项 key（购物车 addon 行，如 resolution_1080p / subtitles）；后端按扣分表定价，前端只传选择意图 */
  addons?: string[];
  /** 前端预估积分，仅核对：与后端重算不一致返回 PRICE_CHANGED，不作扣费依据 */
  expected_credits?: number;
  /** 幂等键：重复提交拒绝，防重复扣费 */
  idempotency_key?: string;
}

interface JobRow {
  id: string;
  workspace_id: string;
  title: string;
  script: string;
  ratio: string;
  resolution: string;
  model: string;
  voice: string;
  avatar_id: string;
  avatar_name: string;
  driver: string;
  source_id: string;
  status: string;
  progress: number;
  output_name: string;
  srt_name: string;
  error: string;
  result: string;
  created_at: string;
  updated_at: string;
  /** 是否烧录字幕（video JSON 顶层）；旧任务无此字段，按 true 理解 */
  subtitles?: boolean;
  /** 以下字段存 video JSON 顶层（无表结构变更）：阶段与积分明细 */
  stage?: string;
  stage_label?: string;
  credits_cost?: number;
  credits_refunded?: boolean;
  balance_after?: number;
  /** 额度制（默认）：本次扣的数字人分钟 / TTS 字数与计费模式，失败按任务 id 退额度 */
  billing_mode?: 'quota' | 'credits';
  quota_minutes?: number;
  quota_tts_chars?: number;
  quote_snapshot?: Record<string, any>;
}

export type ProductionStage = 'queued' | 'subtitle' | 'voice' | 'render' | 'done' | 'failed' | 'cancelled';
const STAGE_LABEL: Record<ProductionStage, string> = {
  queued: '排队中', subtitle: '字幕断句', voice: '配音与分段渲染', render: '总装渲染',
  done: '已完成', failed: '生成失败', cancelled: '已取消',
};

@Injectable()
export class ProductionService implements OnModuleInit {
  private readonly logger = new Logger(ProductionService.name);

  private readonly billing: BillingService;
  /** 进行中任务的进程句柄，取消时用来真正停掉渲染子进程 */
  private readonly running = new Map<string, { child?: ChildProcess; cancelled: boolean }>();

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly workspaces: WorkspacesService,
    private readonly tts: TtsService,
    private readonly digitalHumans: DigitalHumanService,
    private readonly registry: ModelRegistry,
    private readonly ai: AiService,
    // ProductionModule 尚未 import BillingModule：可选注入，未注入时用同一 StorageService
    // 构造无状态的 BillingService（账本事务仍走 db.tx，与注入实例等价）。
    // 后续在 production.module.ts imports 里加 BillingModule 即可走正式注入，删掉兜底。
    @Optional() billing?: BillingService,
    @Optional() config?: DynamicConfigService,
    // 领域事件（全局模块）：成片终态发 job.updated(kind=production)，AI 助手按 ref 精确唤醒
    @Optional() private readonly events?: DomainEventsService,
  ) {
    // 配置中心是全局模块：即使 BillingModule 未注入，兜底实例也带上配置，
    // 保证额度/计费模式开关与后台一致
    this.billing = billing ?? new BillingService(db, config);
  }

  onModuleInit() {
    // 统一流水线：成片任务真相在 content_threads.video（JSON），不再有 production_jobs 表。
    // 崩溃/重启恢复：渲染循环跑在进程内，进程一死这些任务就永远停在中间进度，
    // 前端只会看到一个不动 32% 的进度条，用户不知道该等还是该重试。
    // 启动时把残留的 running 任务标记成可重试的失败态（产物已落盘的除外）。
    try {
      const stale = this.content.staleProductionJobs();
      let marked = 0;
      for (const job of stale) {
        const output = job.output_name
          ? path.join(this.workspaceDir(job.workspace_id), job.output_name)
          : '';
        if (output && fs.existsSync(output) && fs.statSync(output).size > 100_000) {
          // 产物其实已经渲染完了，只是没来得及写库：直接补成成功，别让用户白等。
          this.patch(job.workspace_id, job.id, {
            status: 'success', stage: 'done', stage_label: STAGE_LABEL.done,
            progress: 100,
            error: '',
            result: JSON.stringify({ recovered: true, output }),
          });
          marked += 1;
          continue;
        }
        const row = this.content.getProductionJob(job.workspace_id, job.id) as JobRow | undefined;
        const refunded = row ? this.refundOnce(row, '服务重启中断自动退分') : undefined;
        this.patch(job.workspace_id, job.id, {
          status: 'failed', stage: 'failed', stage_label: STAGE_LABEL.failed,
          error: '渲染进程在任务进行中被重启，这条任务已中断。请重新发起成片（脚本与素材仍在）。'
            + (refunded ? '积分已退回。' : row && Number(row.quota_minutes || 0) > 0 ? '额度已退回。' : ''),
          ...(refunded ? { credits_refunded: true, balance_after: refunded } : row && Number(row.quota_minutes || 0) > 0 ? { credits_refunded: true } : {}),
        });
        marked += 1;
      }
      if (marked) this.logger.warn(`启动恢复：处理了 ${marked} 条残留渲染任务`);
    } catch (err) {
      this.logger.error(`启动恢复残留渲染任务失败：${String(err)}`);
    }
  }

  private dataRoot() {
    return path.resolve(__dirname, '../../data/production');
  }

  private workspaceDir(workspaceId: string) {
    return path.join(this.dataRoot(), workspaceId);
  }

  private workDir(workspaceId: string, jobId: string) {
    return path.join(this.workspaceDir(workspaceId), '.work', jobId);
  }

  create(workspaceId: string, body: CreateProductionDto) {
    const script = String(body?.script ?? '').trim();
    if (!script) throw new BadRequestException('口播稿不能为空，请先填写口播稿再生成。');
    const id = uid();

    /**
     * 画面来源：传了 avatar_id 就走数字人场景，否则维持原来的文稿画面。
     *
     * 数字人的比例/清晰度按 `avatar` 场景校验（它的 models 是空集，表示这个场景
     * 不选文生视频模型——驱动由数字人自己的 driver 决定），但 `model` 列仍要落一个值
     * 给历史任务卡显示，所以缺省用 video 场景的默认模型。
     */
    const avatarId = String(body?.avatar_id ?? '').trim();
    const avatarRow = avatarId ? this.digitalHumans.assertUsable(workspaceId, avatarId) : null;
    const scene: 'video' | 'avatar' = avatarRow ? 'avatar' : 'video';
    // 字幕开关：只有显式 false 才关（缺省/其它值一律按原行为烧录）。
    // 数字人驱动没有无字幕参数，静默忽略会让用户以为关了却仍烧字幕，故在扣分前明确拒绝。
    const subtitles = body?.subtitles !== false;
    if (avatarRow && !subtitles) {
      throw new BadRequestException('数字人成片暂不支持关闭字幕，请开启字幕，或切换到文稿画面后再关闭。');
    }

    // 有效场景 = 目录全集 ∩ 工作台 platform_config.scene 收窄；缺省取工作台默认值
    const videoScene = this.workspaces.effectiveScene(workspaceId, scene);
    // avatar 场景不提供生成模型，取模型校验基准时回落到 video 的开放范围
    const modelScene = this.workspaces.effectiveScene(workspaceId, 'video');
    const rawRatio = body.ratio === undefined || body.ratio === null || String(body.ratio).trim() === ''
      ? videoScene.defaults.ratio
      : String(body.ratio).trim();
    const ratio = rawRatio as RatioKey;
    if (!videoScene.ratios.includes(ratio)) {
      throw new BadRequestException(`当前不支持画幅 ${rawRatio}，请改选 ${videoScene.ratios.join(' / ')} 中的画幅。`);
    }
    const rawResolution = body.resolution === undefined || body.resolution === null || String(body.resolution).trim() === ''
      ? videoScene.defaults.resolution
      : String(body.resolution).trim().toLowerCase();
    const resolution = rawResolution as ResolutionKey;
    const videoResolutions = videoScene.resolutions.video ?? [];
    if (!videoResolutions.includes(resolution)) {
      throw new BadRequestException(`当前不支持清晰度 ${resolutionLabel(rawResolution, 'video')}，请改选 ${videoResolutions.map((r) => resolutionLabel(r, 'video')).join(' / ')}。`);
    }
    // avatar 场景的 models 是空集（驱动决定画面，不选生成模型），
    // 所以校验基准一律取 video 场景的开放模型；落库的 model 只用于任务卡展示。
    const rawModel = body.model === undefined || body.model === null || String(body.model).trim() === ''
      ? modelScene.defaults.model
      : String(body.model).trim();
    const modelKey = rawModel as ModelKey;
    const customModels = this.workspaces.getCustomModels(workspaceId);
    const allowedModels = modelScene.models;
    if (!allowedModels.includes(modelKey)) {
      throw new BadRequestException('所选模型当前不可用，请换一个模型后重试。');
    }
    const modelDef = resolveModelDef(modelKey, customModels);
    if (!modelDef) throw new BadRequestException('所选模型当前不可用，请换一个模型后重试。');
    if (!modelAllowsRatioFor(modelDef, ratio, 'video')) {
      throw new BadRequestException(`模型「${modelDef.label}」不支持画幅 ${ratio}，请改选未划线的画幅，或先切换模型。`);
    }
    if (!modelAllowsResolutionFor(modelDef, resolution, 'video')) {
      throw new BadRequestException(`模型「${modelDef.label}」不支持清晰度 ${resolutionLabel(resolution, 'video')}，请改选未划线的清晰度（如 720P），或先切换模型。`);
    }
    const title = String(body.title ?? '').trim() || script.split(/\r?\n/)[0].slice(0, 30) || '未命名成片';
    /**
     * 音色解析链：请求显式指定 → 数字人绑定音色 → 工作台默认 → 全局 → 内置兜底。
     *
     * 数字人的 voice_key 排在请求参数之后、工作台默认之前：
     * 用户手选了音色就是明确意图，不能被形象绑定覆盖；
     * 没选时用形象自带的声音，符合「这个数字人就是配这个声音」的直觉。
     */
    const voice = String(body.voice ?? '').trim()
      || String(avatarRow?.voice_key ?? '').trim()
      || this.tts.resolveDefault(workspaceId).key;
    this.tts.assertEnabled(workspaceId, voice);
    const sourceId = String(body.source_id ?? '').trim()
      || String(body.content_id ?? '').trim()
      || String(body.topic_id ?? '').trim();
    const ts = now();
    // 计费定版：数字人/音色不扣积分、会员免费供给（全库 + 月额度），非会员仅基础库；
    // 默认额度制扣数字人分钟 + TTS 字数，配置可切回积分制（扣分表 15/18 × 旗舰档位系数）。
    // 文稿画面本机合成免费、不扣额度。校验全部通过后才扣，失败/取消同口径退回（refundOnce）。
    const owner = this.billing.ownerOfWorkspace(workspaceId);
    const benefitState = this.billing.benefitState(owner);
    if (avatarRow) {
      for (const [kind, externalId, label] of [
        // 平台数字人 id 是 gateway:<external_id>，基础库/会员校验必须用 external_id 查网关缓存，
        // 否则 found=false 会绕过非会员基础库限制。
        ['digital_human', avatarRow.external_id ?? avatarId.replace(/^gateway:/, ''), '数字人'],
        ['voice', voice, '音色'],
      ] as Array<['digital_human' | 'voice', string, string]>) {
        const access = assetAccess(this.db, kind, externalId, benefitState.is_member);
        if (access.found && !access.allowed) {
          throw new BadRequestException(
            access.stale
              ? `所选${label}「${access.name ?? externalId}」已从网关目录下架，请换一个${label}。`
              : `所选${label}「${access.name ?? externalId}」为会员全库资产，非会员仅可使用基础库${label}，开通会员后可用全库。`,
          );
        }
      }
    }
    const billingMode = avatarRow ? this.billing.digitalBillingMode() : 'quota';
    const quotaMinutes = avatarRow && billingMode === 'quota' ? estimateDigitalMinutes(script) : 0;
    const quotaTtsChars = avatarRow && billingMode === 'quota' ? estimateTtsChars(script) : 0;
    // 购物车：基础行（额度制 0 / 积分制 15·18）+ 技能商品 + 增值项（1080P/字幕）
    const cartAddons = [
      ...(Array.isArray(body.addons) ? body.addons : []),
      ...(String(resolution).toLowerCase().includes('1080') ? ['resolution_1080p'] : []),
      ...(subtitles ? ['subtitles'] : []),
    ];
    const quoteSnapshot = quoteForUser(this.db, owner, 'production', {
      avatar: !!avatarRow,
      quota_mode: !!avatarRow && billingMode === 'quota',
      skills: Array.isArray(body.skills) ? body.skills : [],
      addons: cartAddons,
    }, { scene: 'production', modelExternalId: modelKey });
    const cost = quoteSnapshot.credits;
    // 不信任前端：预估价只核对（字数/分钟后端实测），扣费按后端重算购物车
    assertPriceUnchanged(body.expected_credits, cost);
    const idem = String(body.idempotency_key ?? '').trim().slice(0, 80);
    if (idem && this.billing.alreadyCharged(idem, workspaceId)) {
      throw new BadRequestException('该请求已提交，请勿重复点击');
    }
    let balanceAfter = this.billing.balanceForWorkspace(workspaceId).credits;
    if (avatarRow && billingMode === 'quota') {
      this.billing.consumeProductionQuota(owner, id, quotaMinutes, quotaTtsChars);
    }
    if (cost > 0) {
      balanceAfter = this.billing.charge(
        'digital_human', avatarRow ? '数字人口播成片' : '成片增值项', cost, id, workspaceId, undefined, quoteSnapshot.snapshot,
      );
    }
    try {
      this.content.insertProductionJob({
        id, workspace_id: workspaceId, title, script, ratio, resolution,
        model: modelKey, voice,
        avatar_id: avatarRow?.id ?? '', avatar_name: avatarRow?.name ?? '', driver: avatarRow?.driver ?? '',
        source_id: sourceId, status: 'queued', progress: 0,
        subtitles,
        stage: 'queued', stage_label: STAGE_LABEL.queued,
        credits_cost: cost, credits_refunded: false, balance_after: balanceAfter,
        billing_mode: billingMode, quota_minutes: quotaMinutes, quota_tts_chars: quotaTtsChars,
        quote_snapshot: quoteSnapshot.snapshot,
        output_name: `${id}.mp4`, srt_name: `${id}.srt`, error: '', result: '',
        created_at: ts, updated_at: ts,
      });
    } catch (e) {
      if (cost > 0) {
        try { this.billing.refund('refund', '数字人口播成片创建失败退分', cost, id, workspaceId); } catch { /* 原错误优先 */ }
      }
      try { this.billing.refundProductionQuota(id); } catch { /* 原错误优先 */ }
      throw e;
    }
    const sourceMeta = {
      source_type: body.source_type || undefined,
      content_id: body.content_id || undefined,
      topic_id: body.topic_id || undefined,
      // 成片技能：不落表，随任务内存态传给断句模型与渲染层；列表最多 5 个，防止 prompt 膨胀
      skills: Array.isArray(body.skills)
        ? body.skills.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
        : [],
      // 渲染路线：显式 openfilm 才走可编辑工程链路（缺 CLI 时自动降级 legacy）
      render_mode: (body.render_mode === 'openfilm' ? 'openfilm' : 'legacy') as 'legacy' | 'openfilm',
      subtitles,
    };
    setImmediate(() => {
      // runJob 现在是 async（文本模型断句要走 await）：未捕获的 rejection 不能把进程带走
      void this.runJob(workspaceId, id, sourceMeta).catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        this.failJob(workspaceId, id, msg);
        this.logger.error(`production job ${id} 未预期异常: ${msg}`);
      });
    });
    return this.detail(workspaceId, id);
  }

  list(workspaceId: string, contentId?: string) {
    // 带 contentId 时只列这条内容线的成片（含 runs 历史）；不带时沿用全工作台列表
    const rows = this.content.listProductionJobs(workspaceId, 100, contentId) as JobRow[];
    return rows.map((r) => this.serialize(r));
  }

  detail(workspaceId: string, jobId: string) {
    const row = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
    if (!row) throw new NotFoundException('成片任务不存在');
    return this.serialize(row);
  }

  /**
   * 生成前报价：前端标注的唯一口径，与 create 实际扣分/扣额度同源。
   * 额度制 credits=0 并明示本次分钟/字数与剩余额度、会员全库/非会员基础库；
   * 积分制明示旗舰档位系数与实际扣分。
   */
  quoteFor(
    workspaceId: string,
    body: { avatar_id?: string; voice?: string; model?: string; script?: string } = {},
  ) {
    const owner = this.billing.ownerOfWorkspace(workspaceId);
    const avatarId = String(body?.avatar_id ?? '').trim();
    const state = this.billing.benefitState(owner);
    const mode = this.billing.digitalBillingMode();
    const tier = resolveTier(this.db, 'production', body?.model ?? null);
    const script = String(body?.script ?? '');
    const minutes = avatarId ? estimateDigitalMinutes(script) : 0;
    const ttsChars = avatarId ? estimateTtsChars(script) : 0;
    const q = quoteForUser(this.db, owner, 'production', {
      avatar: !!avatarId,
      quota_mode: !!avatarId && mode === 'quota',
      skills: Array.isArray((body as any)?.skills) ? (body as any).skills : [],
      addons: [
        ...(Array.isArray((body as any)?.addons) ? (body as any).addons : []),
        ...(String((body as any)?.resolution ?? '').toLowerCase().includes('1080') ? ['resolution_1080p'] : []),
        ...((body as any)?.subtitles ? ['subtitles'] : []),
      ],
    }, { scene: 'production', modelExternalId: body?.model ?? null });
    const avatarAccess = avatarId
      ? assetAccess(this.db, 'digital_human', avatarId.replace(/^gateway:/, ''), state.is_member)
      : null;
    const voiceAccess = body?.voice
      ? assetAccess(this.db, 'voice', String(body.voice), state.is_member)
      : null;
    const quotaMode = !!avatarId && mode === 'quota';
    return {
      ...q,
      credits: q.credits,
      breakdown: q.breakdown,
      balance: this.billing.balanceForWorkspace(workspaceId).credits,
      billing_mode: avatarId ? mode : 'quota',
      is_member: state.is_member,
      feature_access: state.feature_access,
      quotas: state.quotas,
      quota_cost: avatarId ? { digital_human_minutes: minutes, tts_chars: ttsChars } : null,
      tier,
      flagship: tier.flagship,
      tier_coefficient: tier.coefficient,
      asset_access: { digital_human: avatarAccess, voice: voiceAccess },
      basic_only_hint: state.is_member
        ? null
        : '非会员仅可使用基础库数字人/音色，开通会员解锁全库并提升月额度',
    };
  }

  /**
   * 取消进行中的成片：停子进程、置 cancelled、按原扣分退回。
   * 已完成/失败/取消的任务幂等返回现状，绝不重复退分。
   */
  cancel(workspaceId: string, jobId: string) {
    const row = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
    if (!row) throw new NotFoundException('成片任务不存在');
    if (row.status === 'success' || row.status === 'failed' || row.status === 'cancelled') {
      return this.detail(workspaceId, jobId);
    }
    const entry = this.running.get(jobId);
    if (entry) {
      entry.cancelled = true;
      try { entry.child?.kill('SIGTERM'); } catch { /* 进程可能已退出 */ }
    }
    const refundedTo = this.refundOnce(row, '用户取消成片退分');
    const cost = Number(row.credits_cost || 0);
    this.patch(workspaceId, jobId, {
      status: 'cancelled', stage: 'cancelled', stage_label: STAGE_LABEL.cancelled,
      error: cost > 0 ? '已取消，积分已退回。' : Number(row.quota_minutes || 0) > 0 ? '已取消，额度已退回。' : '已取消，未扣积分。',
      ...(refundedTo ? { credits_refunded: true, balance_after: refundedTo } : Number(row.quota_minutes || 0) > 0 ? { credits_refunded: true } : {}),
    });
    return this.detail(workspaceId, jobId);
  }

  /**
   * 退回一次：积分制退分（cost>0 且未退过，返回退后余额）+ 额度制退额度
   * （按任务 id 查 reservations，幂等，不依赖任务 JSON 字段是否还在）。
   */
  private refundOnce(row: JobRow, label: string): number | undefined {
    try {
      this.billing.refundProductionQuota(row.id);
    } catch (e) {
      this.logger.error(`成片退额度失败 job=${row.id}: ${(e as Error).message}`);
    }
    const cost = Number(row.credits_cost || 0);
    if (cost <= 0 || row.credits_refunded) return undefined;
    try {
      return this.billing.refund('refund', label, cost, row.id, row.workspace_id);
    } catch (e) {
      this.logger.error(`成片退分失败 job=${row.id}: ${(e as Error).message}`);
      return undefined;
    }
  }

  /** 失败收尾统一入口：退分 + 用户语言原因 + stage=failed；已取消/已成功不覆盖 */
  private failJob(workspaceId: string, jobId: string, rawMsg: string) {
    const row = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
    if (!row || row.status === 'cancelled' || row.status === 'success') return;
    const refundedTo = this.refundOnce(row, '数字人口播成片失败自动退分');
    const cost = Number(row.credits_cost || 0);
    this.patch(workspaceId, jobId, {
      status: 'failed', stage: 'failed', stage_label: STAGE_LABEL.failed, progress: 0,
      error: this.userError(rawMsg) + (cost > 0 ? (refundedTo ? '积分已退回。' : '退分未成功，请联系管理员核对账单。') : Number(row.quota_minutes || 0) > 0 ? '额度已退回。' : ''),
      ...(refundedTo ? { credits_refunded: true, balance_after: refundedTo } : Number(row.quota_minutes || 0) > 0 ? { credits_refunded: true } : {}),
    });
  }

  /** 技术错误 → 用户语言：不暴露路径/退出码/英文堆栈；已是中文业务提示则原样保留 */
  private userError(msg: string): string {
    const m = String(msg ?? '').trim();
    if (!m) return '成片生成失败，请重试。';
    if (/ENOENT|spawn|python/i.test(m)) return '本机合成环境暂时不可用，请稍后重试；若反复出现请检查本机运行环境。';
    if (/ffmpeg|zoompan|libx264/i.test(m)) return '画面合成失败，请换一个画幅或缩短口播稿后重试。';
    if (/退出码|exit code|Traceback|Error:|\/[A-Za-z0-9_.-]+\//i.test(m)) return '成片合成失败，请重试；若反复失败，请缩短口播稿或换一个音色再试。';
    return m;
  }

  /** 旧任务无 stage 字段时按 status/progress 派生，前端永远有阶段可显示 */
  private stageOf(r: JobRow): { stage: ProductionStage; stageLabel: string } {
    if (r.status === 'success') return { stage: 'done', stageLabel: STAGE_LABEL.done };
    if (r.status === 'failed') return { stage: 'failed', stageLabel: STAGE_LABEL.failed };
    if (r.status === 'cancelled') return { stage: 'cancelled', stageLabel: STAGE_LABEL.cancelled };
    if (r.stage && STAGE_LABEL[r.stage as ProductionStage]) {
      return { stage: r.stage as ProductionStage, stageLabel: r.stage_label || STAGE_LABEL[r.stage as ProductionStage] };
    }
    if (r.status === 'queued') return { stage: 'queued', stageLabel: STAGE_LABEL.queued };
    const p = Number(r.progress || 0);
    return p >= 72
      ? { stage: 'render', stageLabel: STAGE_LABEL.render }
      : { stage: 'voice', stageLabel: STAGE_LABEL.voice };
  }

  private serialize(r: JobRow) {
    return {
      id: r.id,
      title: r.title,
      status: r.status,
      ...this.stageOf(r),
      // 积分明细：cost 为本次实际扣分（文稿画面为 0），refunded 表示已退回
      // 历史 run 的精简记录不带 credits_cost：宁可不给，也不谎报「未扣积分」
      credits: r.credits_cost === undefined ? undefined : {
        cost: Number(r.credits_cost || 0),
        balanceAfter: r.balance_after ?? this.billing.balance().credits,
        refunded: !!r.credits_refunded,
      },
      refunded: !!r.credits_refunded,
      billing_mode: r.billing_mode ?? (Number(r.credits_cost || 0) > 0 ? 'credits' : 'quota'),
      quota: r.quota_minutes === undefined && r.quota_tts_chars === undefined ? undefined : {
        digital_human_minutes: Number(r.quota_minutes || 0),
        tts_chars: Number(r.quota_tts_chars || 0),
        refunded: !!r.credits_refunded,
      },
      progress: Number(r.progress || 0),
      ratio: r.ratio,
      resolution: r.resolution || SCENE_CONFIG.video.defaults.resolution,
      model: r.model || SCENE_CONFIG.video.defaults.model,
      voice: r.voice,
      avatar_id: r.avatar_id || undefined,
      avatar_name: r.avatar_name || undefined,
      // 旧任务无 subtitles 字段：按原行为（烧录）报 true
      subtitles: r.subtitles !== false,
      driver: r.driver || undefined,
      source_id: r.source_id || undefined,
      content_id: (r as any).content_id || undefined,
      output_name: r.output_name || undefined,
      srt_name: r.srt_name || undefined,
      output_url: r.status === 'success' ? `/api/workspaces/${r.workspace_id}/production/output/${r.output_name}` : undefined,
      // 关闭字幕的任务不提供字幕轨下载（渲染层亦不产出 .srt）
      srt_url: r.status === 'success' && r.subtitles !== false ? `/api/workspaces/${r.workspace_id}/production/output/${r.srt_name}` : undefined,
      error: r.error || undefined,
      result: (() => {
        if (!r.result) return null;
        const parsed = JSON.parse(r.result);
        // 剪映草稿 zip 由附加导出写入 result；补一个直接可用的下载链接给前端。
        if (parsed?.jianying_zip && !parsed.jianying_url) {
          parsed.jianying_url = `/api/workspaces/${r.workspace_id}/production/output/${parsed.jianying_zip}`;
        }
        return parsed;
      })(),
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  /** 解析产物路径：只接受本工作台输出目录内的普通文件，防目录穿越 */
  resolveOutput(workspaceId: string, name: string): string {
    const safe = path.basename(String(name || ''));
    if (!safe || safe !== String(name) || !/^[A-Za-z0-9_.-]+$/.test(safe)) {
      throw new NotFoundException('产物不存在');
    }
    const root = path.resolve(this.workspaceDir(workspaceId));
    const target = path.resolve(root, safe);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new NotFoundException('产物不存在');
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      throw new NotFoundException('产物不存在');
    }
    return target;
  }

  remove(workspaceId: string, jobId: string) {
    const row = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
    if (!row) throw new NotFoundException('成片任务不存在');
    this.content.removeProductionJob(workspaceId, jobId);
    // 剪映草稿 zip 用固定名 <jobId>-jianying.zip 存在根目录，一并清理
    for (const name of [row.output_name, row.srt_name, `${jobId}-jianying.zip`]) {
      if (!name) continue;
      try {
        const p = path.resolve(this.workspaceDir(workspaceId), path.basename(name));
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch (e) {
        this.logger.warn(`删除产物失败: ${(e as Error).message}`);
      }
    }
    try {
      fs.rmSync(this.workDir(workspaceId, jobId), { recursive: true, force: true });
    } catch (e) {
      this.logger.warn(`删除工作目录失败: ${(e as Error).message}`);
    }
    return { ok: true };
  }

  /**
   * 数字人 spec：给 Python 脚本的形状。
   *
   * 返回 null 表示这条任务走原来的文稿画面。返回对象时 image 是**绝对路径**——
   * 形象图在 data/digital-human/<ws>/ 下，Python 侧不该知道这个布局。
   *
   * 形象在任务入队后被删/停用/取消授权：直接抛错让任务失败，
   * 而不是悄悄退回文稿画面——用户点了「数字人」，给他一条没有人的片子是错的。
   */
  private avatarSpec(row: JobRow) {
    const id = String(row.avatar_id ?? '').trim();
    if (!id) return null;
    // 平台数字人：形象图在平台资产里，驱动固定本地形象合成；入队后被下架/图丢失则明确失败并退额度。
    if (id.startsWith('gateway:')) {
      const platform = this.digitalHumans.resolvePlatform(id);
      if (!platform) {
        throw new Error(`平台数字人已不存在（${row.avatar_name || id}），请重新选择形象后再出片`);
      }
      if (!platform.renderable) {
        throw new Error(
          platform.status === 'offline' || platform.status === 'stale'
            ? `平台数字人「${platform.row.name}」已下架/维护中，请换一个数字人再出片`
            : !platform.image
              ? `平台数字人「${platform.row.name}」的形象图尚未配置，维护中，暂不可出片`
              : `平台数字人「${platform.row.name}」的本地驱动不可用：${platform.driver.reason ?? '未知原因'}`,
        );
      }
      return {
        id,
        name: platform.row.name,
        driver: 'local',
        image: platform.image,
        external_id: platform.row.external_id,
        source: 'gateway',
        drive_mode: 'local_composite',
      };
    }
    const avatar = this.digitalHumans.find(row.workspace_id, id);
    if (!avatar) {
      throw new Error(`数字人已不存在（${row.avatar_name || id}），请重新选择形象后再出片`);
    }
    if (!avatar.consent) {
      throw new Error(`数字人 ${avatar.name} 的授权确认已被撤销，请重新确认后再出片`);
    }
    const image = this.digitalHumans.imagePath(avatar);
    if (!image || !fs.existsSync(image)) {
      throw new Error(`数字人 ${avatar.name} 的形象图丢失，请重新上传后再出片`);
    }
    return {
      id: avatar.id,
      name: avatar.name,
      driver: avatar.driver || row.driver || 'local',
      image,
    };
  }

  private patch(workspaceId: string, jobId: string, fields: Record<string, any>) {
    // cancelled 是终态：子进程迟到的 progress/success 回调不能把已取消任务复活
    if (fields.status !== 'cancelled') {
      const cur = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
      if (cur?.status === 'cancelled') return;
    }
    this.content.patchProductionJob(workspaceId, jobId, fields);
    // 终态事件：与 JobsService 的 job.updated 同名同形，kind=production 区分，
    // 订阅方（AI 助手/实时推送）按 jobId 精确匹配，不串单
    if (fields.status && ['success', 'failed', 'cancelled'].includes(String(fields.status))) {
      try {
        this.events?.emit('job.updated', {
          jobId, workspaceId, kind: 'production',
          status: String(fields.status), stage: String(fields.stage ?? ''),
        });
      } catch { /* 事件失败不拖垮渲染主链路，getRun 对账兜底 */ }
    }
  }

  private isCancelled(jobId: string) {
    return !!this.running.get(jobId)?.cancelled;
  }

  /**
   * 成片成功后额外产出一份剪映草稿 zip，用户下载解压即可二次剪辑。
   * 依赖 pyJianYingDraft 未装 / 任何导出异常都只记 warning，绝不阻断成片主链路。
   * 返回 { jianying_zip, jianying_url, subtitle_count } 或 null（失败）。
   */
  private async exportJianyingDraft(params: {
    workspaceId: string; jobId: string; title: string; ratio: string;
    mp4: string; srt: string; duration: number;
  }): Promise<{ jianying_zip: string; jianying_url: string; subtitle_count: number } | null> {
    const { workspaceId, jobId, title, ratio, mp4, srt, duration } = params;
    if (!fs.existsSync(mp4)) return null;
    // 关闭字幕的任务不产出 .srt：剪映草稿依赖字幕轨，直接跳过（调用方给出对应提示）
    if (srt && !fs.existsSync(srt)) return null;
    const ratioDef = RATIOS.find((r) => r.key === ratio);
    const width = ratioDef?.displayPixel?.width || ratioDef?.width || 1080;
    const height = ratioDef?.displayPixel?.height || ratioDef?.height || 1920;
    const draftRoot = path.join(this.workDir(workspaceId, jobId), 'jianying');
    const specFile = path.join(draftRoot, 'spec.json');
    try {
      fs.mkdirSync(draftRoot, { recursive: true });
      fs.writeFileSync(specFile, JSON.stringify({
        draft_root: draftRoot,
        draft_name: jobId,
        mp4,
        srt,
        duration,
        width,
        height,
        fps: 25,
        title,
      }, null, 2), 'utf8');
      const script = path.resolve(__dirname, '../../scripts/jianying_draft_export.py');
      const python = runtimeConfigString('system.python_bin', '/usr/bin/python3');
      const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(python, [script, specFile], {
          cwd: path.resolve(__dirname, '../..'),
          env: { ...process.env },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '', stderr = '';
        child.stdout.on('data', (c) => { stdout += c.toString(); });
        child.stderr.on('data', (c) => { stderr += c.toString(); });
        child.on('error', (e) => resolve({ code: null, stdout, stderr: stderr + e.message }));
        child.on('close', (code) => resolve({ code, stdout, stderr }));
      });
      const resultLine = out.stdout.split(/\r?\n/).find((l) => l.startsWith('RESULT:'));
      const errorLine = out.stdout.split(/\r?\n/).find((l) => l.startsWith('ERROR:'));
      if (out.code === 0 && resultLine) {
        const r = JSON.parse(resultLine.slice('RESULT:'.length));
        if (r.ok) {
          // 下载路由 resolveOutput 只认 workspaceDir 根目录；把 zip 拷过去用固定名，避免和 mp4 混淆。
          const zipName = `${jobId}-jianying.zip`;
          fs.copyFileSync(r.zip, path.join(this.workspaceDir(workspaceId), zipName));
          return {
            jianying_zip: zipName,
            jianying_url: `/api/workspaces/${workspaceId}/production/output/${zipName}`,
            subtitle_count: r.subtitle_count || 0,
          };
        }
      }
      const reason = errorLine
        ? JSON.parse(errorLine.slice('ERROR:'.length)).reason
        : (out.stderr.trim().slice(-300) || `剪映草稿导出进程退出码 ${out.code}`);
      this.logger.warn(`production job ${jobId} 剪映草稿导出跳过: ${reason}`);
      return null;
    } catch (e) {
      this.logger.warn(`production job ${jobId} 剪映草稿导出异常: ${(e as Error).message}`);
      return null;
    }
  }

  private async runJob(
    workspaceId: string,
    jobId: string,
    sourceMeta: {
      source_type?: string; content_id?: string; topic_id?: string;
      skills?: string[]; render_mode?: 'legacy' | 'openfilm'; subtitles?: boolean;
    } = {},
  ): Promise<void> {
    const row = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
    if (!row || row.status === 'cancelled') return;
    // 字幕开关以落库值为准（sourceMeta 仅作同值透传）；旧任务无字段按烧录
    const subtitles = row.subtitles !== false && sourceMeta.subtitles !== false;
    this.running.set(jobId, { cancelled: false });
    const outDir = this.workspaceDir(workspaceId);
    const workDir = this.workDir(workspaceId, jobId);
    fs.mkdirSync(outDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });

    /**
     * avatarSpec() 会抛（形象在入队后被删/撤销授权/图片丢失）。
     * runJob 是 setImmediate 调起来的，未捕获的 throw 会把整个 API 进程带走，
     * 所以这里就地兜住：把这条任务标失败，用户看得到原因，别的任务不受影响。
     */
    let avatar: ReturnType<ProductionService['avatarSpec']> = null;
    try {
      avatar = this.avatarSpec(row);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.failJob(workspaceId, jobId, msg);
      this.running.delete(jobId);
      this.logger.error(`production job ${jobId} 数字人不可用: ${msg}`);
      return;
    }

    this.patch(workspaceId, jobId, {
      status: 'running', progress: 2, stage: 'subtitle', stage_label: STAGE_LABEL.subtitle,
    });

    /**
     * 成片选的模型是文本模型（本地引擎 / BYOK）时，用它把口播稿拆成字幕短句；
     * 模型读不到 / 调用失败 / 改动了原文 → 退回 python 的 split_script，并在结果里记 warning。
     * 内置视频模型（Seedance…）不走这一步，保持本地断句。
     */
    const seg = await this.segmentByModel(row, workspaceId, sourceMeta.skills ?? []);
    let segments: string[] | undefined;
    let modelUse: { key: string; label: string; latencyMs: number; segments: number } | undefined;
    let segWarning = '';
    if (seg) {
      if (seg.ok && seg.segments && seg.info) {
        segments = seg.segments;
        modelUse = { ...seg.info, segments: seg.segments.length };
      } else {
        segWarning = seg.reason || '';
      }
    }
    if (this.isCancelled(jobId)) { this.running.delete(jobId); return; }

    /**
     * 方案 A：显式选 openfilm 且非数字人 → 走可编辑 film 工程链路（film/ + MP4 + timeline.json）。
     * CLI 不可用 / 渲染失败时降级下面的 legacy python 链路，用户无感。
     * openfilm 渲染器暂无无字幕参数（字幕写进 film 工程）：关闭字幕时不走这条，
     * 回落 legacy 并在结果 warnings 里说明，避免「关了字幕却仍烧录」。
     */
    let subtitleWarning = '';
    if (sourceMeta.render_mode === 'openfilm' && !avatar && !subtitles) {
      subtitleWarning = '已关闭字幕：可编辑工程暂不支持无字幕，本次已自动改用标准成片。';
    }
    if (sourceMeta.render_mode === 'openfilm' && !avatar && subtitles) {
      const probe = await probeOpenFilm();
      if (probe.ok) {
        try {
          this.patch(workspaceId, jobId, { status: 'running', progress: 5, stage: 'render', stage_label: '渲染画面' });
          const ofResult = await renderWithOpenFilm({
            workspaceId,
            jobId,
            title: row.title,
            script: row.script,
            ratio: row.ratio,
            resolution: row.resolution || SCENE_CONFIG.video.defaults.resolution,
            voice: row.voice,
            segments,
            skills: sourceMeta.skills ?? [],
            workDir,
            output: path.join(outDir, `${jobId}.mp4`),
            srt: path.join(outDir, `${jobId}.srt`),
            onProgress: (p) => this.patch(workspaceId, jobId, {
              progress: Math.max(3, Math.min(99, Math.round(p))),
              stage: 'render', stage_label: '渲染画面',
            }),
          });
          const result: any = { ...ofResult, subtitles };
          if (modelUse) result.model_use = modelUse;
          if (segWarning) result.warnings = [...(result.warnings || []), segWarning];
          const jy = await this.exportJianyingDraft({
            workspaceId, jobId, title: row.title, ratio: row.ratio,
            mp4: ofResult.output, srt: ofResult.srt, duration: ofResult.duration,
          });
          if (jy) Object.assign(result, jy);
          else result.warnings = [...(result.warnings || []), '剪映草稿导出不可用（未安装 pyJianYingDraft），可直接下载 MP4 剪辑'];
          fs.writeFileSync(path.join(workDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
          this.patch(workspaceId, jobId, {
            status: 'success', progress: 100, result: JSON.stringify(result), error: '',
            stage: 'done', stage_label: STAGE_LABEL.done,
          });
          this.running.delete(jobId);
          this.logger.log(`production job ${jobId} success (openfilm): ${ofResult.film_dir}`);
          return;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.logger.warn(`production job ${jobId} openfilm 失败，降级 legacy: ${msg}`);
          if (this.isCancelled(jobId)) { this.running.delete(jobId); return; }
          this.patch(workspaceId, jobId, { progress: 3, stage: 'voice', stage_label: STAGE_LABEL.voice });
          // 继续走下面的 legacy python 链路
        }
      } else {
        this.logger.warn(`production job ${jobId} openfilm 不可用(${probe.reason})，降级 legacy`);
      }
    }

    const jobSpec = {
      job_id: jobId,
      workspace_id: workspaceId,
      script: row.script,
      title: row.title,
      ratio: row.ratio,
      resolution: row.resolution || SCENE_CONFIG.video.defaults.resolution,
      model: row.model || SCENE_CONFIG.video.defaults.model,
      voice: row.voice,
      // 文本模型断好的字幕段（可选）；没有就让 python 用 split_script(script)
      ...(segments ? { segments } : {}),
      // 数字人：把形象图的绝对路径解析好再交给 Python，脚本不碰 data 目录布局。
      // 驱动 key 也一起传，脚本按它选驱动实现。
      avatar,
      source_id: row.source_id || undefined,
      source_type: sourceMeta.source_type || undefined,
      content_id: sourceMeta.content_id || undefined,
      topic_id: sourceMeta.topic_id || undefined,
      // 成片环节勾选的技能（渲染层可读，当前 python 脚本忽略）
      skills: sourceMeta.skills ?? [],
      // 字幕开关（渲染契约）：false 时 python 须跳过帧图正文烧录与 write_srt，
      // 即 make_frame 不画 body_lines、且不产出 .srt；true/缺省保持原行为。
      subtitles,
      // 渲染路线记录（降级到 legacy 时这里是 legacy，便于审计）
      render_mode: 'legacy',
      output: path.join(outDir, `${jobId}.mp4`),
      srt: path.join(outDir, `${jobId}.srt`),
      workdir: workDir,
    };
    const specFile = path.join(workDir, 'job.json');
    fs.writeFileSync(specFile, JSON.stringify(jobSpec, null, 2), 'utf8');

    if (this.isCancelled(jobId)) { this.running.delete(jobId); return; }
    this.patch(workspaceId, jobId, {
      status: 'running', progress: 3, stage: 'voice', stage_label: STAGE_LABEL.voice,
    });
    const script = path.resolve(__dirname, '../../scripts/production_render.py');
    const python = runtimeConfigString('system.python_bin', '/usr/bin/python3');
    const child = spawn(python, [script, specFile], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const entry = this.running.get(jobId);
    if (entry) entry.child = child;
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.stdout.on('data', (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        const m = line.match(/PROGRESS:(\d+)/);
        if (m) {
          const p = Math.max(3, Math.min(99, Number(m[1])));
          // python 流水线：6~72 逐段配音+分段渲染，72 后总装（拼接/字幕/成片）
          const stage: ProductionStage = p >= 72 ? 'render' : 'voice';
          this.patch(workspaceId, jobId, { progress: p, stage, stage_label: STAGE_LABEL[stage] });
        }
      }
    });
    child.on('error', (e) => {
      const cancelled = this.isCancelled(jobId);
      this.running.delete(jobId);
      if (!cancelled) this.failJob(workspaceId, jobId, e.message);
    });
    child.on('close', (code) => {
      const cancelled = this.isCancelled(jobId);
      this.running.delete(jobId);
      if (cancelled) return; // cancel() 已置终态并退分，迟到回调不覆盖
      let result: any = null;
      try {
        const f = path.join(workDir, 'result.json');
        if (fs.existsSync(f)) result = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch (e) {
        this.logger.warn(`读取成片结果失败: ${(e as Error).message}`);
      }
      // 字幕断句模型的使用记录 / 回落原因，跟着结果一起返回给任务卡
      if (result) {
        result.subtitles = subtitles;
        if (modelUse) result.model_use = modelUse;
        const extraWarnings = [segWarning, subtitleWarning].filter(Boolean);
        if (extraWarnings.length) {
          result.warnings = [...(Array.isArray(result.warnings) ? result.warnings : []), ...extraWarnings];
        }
      }
      if (code === 0 && result?.status === 'success') {
        // 剪映草稿导出是附加增强，异步做完后连同结果一起 patch；失败只记 warning 不阻断成片。
        void (async () => {
          const jy = await this.exportJianyingDraft({
            workspaceId, jobId, title: row.title, ratio: row.ratio,
            mp4: result.output, srt: result.srt || path.join(outDir, `${jobId}.srt`),
            duration: Number(result.duration) || 0,
          });
          if (jy) Object.assign(result, jy);
          else result.warnings = [...(Array.isArray(result.warnings) ? result.warnings : []),
            subtitles
              ? '剪映草稿导出不可用（未安装 pyJianYingDraft），可直接下载 MP4 剪辑'
              : '已关闭字幕，未生成剪映草稿字幕轨，可直接下载 MP4 剪辑'];
          try { fs.writeFileSync(path.join(workDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8'); } catch { /* ignore */ }
          this.patch(workspaceId, jobId, {
            status: 'success', progress: 100, result: JSON.stringify(result), error: '',
            stage: 'done', stage_label: STAGE_LABEL.done,
          });
          this.logger.log(`production job ${jobId} success: ${result.output}`);
        })();
      } else {
        const msg = result?.error || stderr.trim().slice(-800) || `合成进程退出码 ${code}`;
        this.failJob(workspaceId, jobId, msg);
        this.logger.error(`production job ${jobId} failed: ${msg}`);
      }
    });
  }

  /**
   * 用成片所选模型做「字幕断句」：仅当所选模型是文本模型（kind 含 text，如本地引擎分组模型）时调用。
   * 返回 null = 不该用模型（内置视频模型 / 模型不存在 / 已停用），走 python 的 split_script。
   *
   * 模型输出只接受「只断句不改字」：去掉空白与标点后必须与原文逐字相同，否则放弃结果回落本地断句。
   */
  private async segmentByModel(
    row: JobRow,
    workspaceId: string,
    picked: string[] = [],
  ): Promise<{
    ok: boolean;
    segments?: string[];
    info?: { key: string; label: string; latencyMs: number };
    reason?: string;
  } | null> {
    const script = String(row.script ?? '').trim();
    if (!script) return null;
    const resolved = this.registry.resolveExplicit(row.model, workspaceId);
    if (!resolved.row || !resolved.adapter) return null;
    if (!parseKinds(resolved.row.kind).includes('text')) return null;

    const prompt = [
      '把下面的口播稿拆成适合竖屏视频字幕的短句。',
      '要求：每句一行，每行 12~22 个字，优先在标点处断开；',
      '只允许断句和换行，不得改写、增删任何文字；不要输出编号、引号、解释或 Markdown。',
      '',
      script,
    ].join('\n');

    const started = Date.now();
    try {
      const res = await resolved.adapter.chat(resolved.row, {
        // 成片技能的正文注入到这里：断句模型按用户勾选的 SKILL.md 方法拆句。
        // 仍然受「只断句不改字」的硬校验约束——技能只能影响断句策略，不能改稿。
        system: '你是视频字幕编辑，只做断句，不改写原文。' + this.ai.skillSystem('production', picked),
        prompt,
        temperature: 0.2,
        timeoutMs: runtimeConfigNumber('model.production_segment_timeout_ms', 90_000),
      });
      const text = String(res.text ?? '').trim();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return { ok: false, reason: `模型「${resolved.row.label}」未返回字幕分段，已改用本地断句` };
      const strip = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, '');
      if (strip(lines.join('')) !== strip(script)) {
        return { ok: false, reason: `模型「${resolved.row.label}」的分段改动了原文，已改用本地断句` };
      }
      if (lines.length > 60) {
        return { ok: false, reason: `模型「${resolved.row.label}」分段过多（${lines.length} 段），已改用本地断句` };
      }
      return {
        ok: true,
        segments: lines,
        info: { key: resolved.row.key, label: resolved.row.label, latencyMs: Date.now() - started },
      };
    } catch (e) {
      return {
        ok: false,
        reason: `模型「${resolved.row.label}」调用失败（${(e as Error).message}），已改用本地断句`,
      };
    }
  }
}
