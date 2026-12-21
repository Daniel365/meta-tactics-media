import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import {
  SCENE_CONFIG, RATIOS, allowedModelsForScene, modelAllowsRatioFor, modelAllowsResolutionFor, resolveModelDef,
  type ModelKey, type RatioKey, type ResolutionKey,
} from '../common/catalog/catalog';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { TtsService } from '../tts/tts.service';
import { DigitalHumanService } from '../digital-human/digital-human.service';
import { AiService } from '../common/ai.service';
import { ModelRegistry } from '../models/registry.service';
import { parseKinds } from '../common/catalog/model-kinds';
import { spawn } from 'node:child_process';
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
}

@Injectable()
export class ProductionService implements OnModuleInit {
  private readonly logger = new Logger(ProductionService.name);

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly workspaces: WorkspacesService,
    private readonly tts: TtsService,
    private readonly digitalHumans: DigitalHumanService,
    private readonly registry: ModelRegistry,
    private readonly ai: AiService,
  ) {}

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
            status: 'success',
            progress: 100,
            error: '',
            result: JSON.stringify({ recovered: true, output }),
          });
          marked += 1;
          continue;
        }
        this.patch(job.workspace_id, job.id, {
          status: 'failed',
          error: '渲染进程在任务进行中被重启，这条任务已中断。请重新发起成片（脚本与素材仍在）。',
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
    if (!script) throw new Error('口播稿不能为空');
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

    // 有效场景 = 目录全集 ∩ 工作台 platform_config.scene 收窄；缺省取工作台默认值
    const videoScene = this.workspaces.effectiveScene(workspaceId, scene);
    // avatar 场景不提供生成模型，取模型校验基准时回落到 video 的开放范围
    const modelScene = this.workspaces.effectiveScene(workspaceId, 'video');
    const rawRatio = body.ratio === undefined || body.ratio === null || String(body.ratio).trim() === ''
      ? videoScene.defaults.ratio
      : String(body.ratio).trim();
    const ratio = rawRatio as RatioKey;
    if (!videoScene.ratios.includes(ratio)) {
      throw new BadRequestException(`ratio 不支持：${rawRatio}。可选：${videoScene.ratios.join(' / ')}`);
    }
    const rawResolution = body.resolution === undefined || body.resolution === null || String(body.resolution).trim() === ''
      ? videoScene.defaults.resolution
      : String(body.resolution).trim().toLowerCase();
    const resolution = rawResolution as ResolutionKey;
    const videoResolutions = videoScene.resolutions.video ?? [];
    if (!videoResolutions.includes(resolution)) {
      throw new BadRequestException(`resolution 不支持：${rawResolution}。可选：${videoResolutions.join(' / ')}`);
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
      throw new BadRequestException(`model 不支持：${rawModel}。可选：${allowedModels.join(' / ')}`);
    }
    const modelDef = resolveModelDef(modelKey, customModels);
    if (!modelDef) throw new BadRequestException(`model 不支持：${rawModel}`);
    if (!modelAllowsRatioFor(modelDef, ratio, 'video')) {
      throw new BadRequestException(`ratio 不支持：模型 ${modelDef.label} 不支持比例 ${ratio}`);
    }
    if (!modelAllowsResolutionFor(modelDef, resolution, 'video')) {
      throw new BadRequestException(`resolution 不支持：模型 ${modelDef.label} 不支持清晰度 ${resolution}`);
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
    this.content.insertProductionJob({
      id, workspace_id: workspaceId, title, script, ratio, resolution,
      model: modelKey, voice,
      avatar_id: avatarRow?.id ?? '', avatar_name: avatarRow?.name ?? '', driver: avatarRow?.driver ?? '',
      source_id: sourceId, status: 'queued', progress: 0,
      output_name: `${id}.mp4`, srt_name: `${id}.srt`, error: '', result: '',
      created_at: ts, updated_at: ts,
    });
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
    };
    setImmediate(() => {
      // runJob 现在是 async（文本模型断句要走 await）：未捕获的 rejection 不能把进程带走
      void this.runJob(workspaceId, id, sourceMeta).catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        this.patch(workspaceId, id, { status: 'failed', error: msg, progress: 0 });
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

  private serialize(r: JobRow) {
    return {
      id: r.id,
      title: r.title,
      status: r.status,
      progress: Number(r.progress || 0),
      ratio: r.ratio,
      resolution: r.resolution || SCENE_CONFIG.video.defaults.resolution,
      model: r.model || SCENE_CONFIG.video.defaults.model,
      voice: r.voice,
      avatar_id: r.avatar_id || undefined,
      avatar_name: r.avatar_name || undefined,
      driver: r.driver || undefined,
      source_id: r.source_id || undefined,
      content_id: (r as any).content_id || undefined,
      output_name: r.output_name || undefined,
      srt_name: r.srt_name || undefined,
      output_url: r.status === 'success' ? `/api/workspaces/${r.workspace_id}/production/output/${r.output_name}` : undefined,
      srt_url: r.status === 'success' ? `/api/workspaces/${r.workspace_id}/production/output/${r.srt_name}` : undefined,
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
    this.content.patchProductionJob(workspaceId, jobId, fields);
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
      const python = process.env.PYTHON_BIN || '/usr/bin/python3';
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
      skills?: string[]; render_mode?: 'legacy' | 'openfilm';
    } = {},
  ): Promise<void> {
    const row = this.content.getProductionJob(workspaceId, jobId) as JobRow | undefined;
    if (!row) return;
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
      this.patch(workspaceId, jobId, { status: 'failed', error: msg, progress: 0 });
      this.logger.error(`production job ${jobId} 数字人不可用: ${msg}`);
      return;
    }

    this.patch(workspaceId, jobId, { status: 'running', progress: 2 });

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

    /**
     * 方案 A：显式选 openfilm 且非数字人 → 走可编辑 film 工程链路（film/ + MP4 + timeline.json）。
     * CLI 不可用 / 渲染失败时降级下面的 legacy python 链路，用户无感。
     */
    if (sourceMeta.render_mode === 'openfilm' && !avatar) {
      const probe = await probeOpenFilm();
      if (probe.ok) {
        try {
          this.patch(workspaceId, jobId, { status: 'running', progress: 5 });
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
            }),
          });
          const result: any = { ...ofResult };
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
          });
          this.logger.log(`production job ${jobId} success (openfilm): ${ofResult.film_dir}`);
          return;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.logger.warn(`production job ${jobId} openfilm 失败，降级 legacy: ${msg}`);
          this.patch(workspaceId, jobId, { progress: 3 });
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
      // 渲染路线记录（降级到 legacy 时这里是 legacy，便于审计）
      render_mode: 'legacy',
      output: path.join(outDir, `${jobId}.mp4`),
      srt: path.join(outDir, `${jobId}.srt`),
      workdir: workDir,
    };
    const specFile = path.join(workDir, 'job.json');
    fs.writeFileSync(specFile, JSON.stringify(jobSpec, null, 2), 'utf8');

    this.patch(workspaceId, jobId, { status: 'running', progress: 3 });
    const script = path.resolve(__dirname, '../../scripts/production_render.py');
    const python = process.env.PYTHON_BIN || '/usr/bin/python3';
    const child = spawn(python, [script, specFile], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.stdout.on('data', (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        const m = line.match(/PROGRESS:(\d+)/);
        if (m) {
          const p = Math.max(3, Math.min(99, Number(m[1])));
          this.patch(workspaceId, jobId, { progress: p });
        }
      }
    });
    child.on('error', (e) => {
      this.patch(workspaceId, jobId, { status: 'failed', error: e.message, progress: 0 });
    });
    child.on('close', (code) => {
      let result: any = null;
      try {
        const f = path.join(workDir, 'result.json');
        if (fs.existsSync(f)) result = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch (e) {
        this.logger.warn(`读取成片结果失败: ${(e as Error).message}`);
      }
      // 字幕断句模型的使用记录 / 回落原因，跟着结果一起返回给任务卡
      if (result) {
        if (modelUse) result.model_use = modelUse;
        if (segWarning) {
          result.warnings = [...(Array.isArray(result.warnings) ? result.warnings : []), segWarning];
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
          else result.warnings = [...(Array.isArray(result.warnings) ? result.warnings : []), '剪映草稿导出不可用（未安装 pyJianYingDraft），可直接下载 MP4 剪辑'];
          try { fs.writeFileSync(path.join(workDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8'); } catch { /* ignore */ }
          this.patch(workspaceId, jobId, {
            status: 'success', progress: 100, result: JSON.stringify(result), error: '',
          });
          this.logger.log(`production job ${jobId} success: ${result.output}`);
        })();
      } else {
        const msg = result?.error || stderr.trim().slice(-800) || `合成进程退出码 ${code}`;
        this.patch(workspaceId, jobId, { status: 'failed', error: msg, progress: 0 });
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
        timeoutMs: Number(process.env.AI_PRODUCTION_SEGMENT_TIMEOUT || 90_000),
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
