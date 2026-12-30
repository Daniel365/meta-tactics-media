import { Body, Controller, Get, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { SourcesService } from './sources.service';
import { SourcesAnalysisService } from './sources-analysis.service';
import { TopicCollectScheduleService } from './topic-collect-schedule.service';
import { CollectRiskGuard } from '../risk/collect-risk.guard';
import { RiskService } from '../risk/risk.service';

@Controller('workspaces/:id/sources')
export class SourcesController {
  constructor(
    private readonly svc: SourcesService,
    private readonly risk: RiskService,
    private readonly analysisSvc: SourcesAnalysisService,
    private readonly topicSchedule: TopicCollectScheduleService,
  ) {}

  @Get()
  list(@Param('id') id: string, @Query() q: any) { return this.svc.list(id, q); }

  @Get('stats')
  stats(@Param('id') id: string) { return this.svc.stats(id); }

  /** 旧飙升接口已下线合成数：保留路由返回空+明示，防旧前端缓存继续展示估算环比/曲线 */
  @Get('rising')
  rising(@Param('id') id: string) { return this.svc.rising(id); }

  /** 双窗变化聚合（P0-7）：选题抽屉五层 + insights 变化区共用，?window=3|7|14 */
  @Get('trend')
  trend(@Param('id') id: string, @Query() q: any) { return this.analysisSvc.trend(id, q ?? {}); }

  /** 热点分析聚合（P0）：结论/KPI/分平台分位/关键词/发布时间/低粉散点/完整度/Top，一次返回 */
  @Get('analysis')
  hotspotAnalysis(@Param('id') id: string, @Query() q: any) { return this.analysisSvc.analysis(id, q ?? {}); }

  /** 热词区（P1 图8）：单独接口异步加载，慢通道不进 analysis 首屏同步链 */
  @Get('analysis/hot-words')
  hotspotHotWords(@Param('id') id: string, @Query() q: any) { return this.analysisSvc.hotWords(id, q ?? {}); }

  @Post()
  create(@Param('id') id: string, @Body() body: any) { return this.svc.create(id, body); }

  @Post('import')
  importUrls(@Param('id') id: string, @Body() body: { urls: string[] }) {
    return this.svc.importUrls(id, Array.isArray(body?.urls) ? body.urls : []);
  }

  /**
   * 文章解析预览（P0/P1）：单篇/批量粘贴每行一链，后端校验后代理网关
   * POST /v1/parse/articles（≤5 同步、>5 async 建任务回 job_id），
   * 逐篇状态+预览/人话失败；密钥不下发前端。
   * 与采集同守卫：IP 黑名单 + 限流。
   */
  @UseGuards(CollectRiskGuard)
  @Post('article-parse')
  parseArticles(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.parseArticles(id, body ?? {}, { userId: this.risk.userIdForRequest(req, id) });
  }

  /**
   * 文章解析 async 任务（P1，>5 篇）：查进度/取消/重试失败。
   * 后端代理网关 jobs 接口，密钥不下发；workspace 归属在 service 逐条核对。
   * 查进度是轮询，不挂采集限流守卫（否则轮询自己把自己限掉）；
   * 重试会真打上游，挂守卫；取消不挂，限流时也要能停。
   */
  @Get('article-parse/jobs/:jobId')
  articleParseJob(@Req() req: any, @Param('id') id: string, @Param('jobId') jobId: string) {
    return this.svc.articleParseJob(id, jobId, { userId: this.risk.userIdForRequest(req, id) });
  }

  @Post('article-parse/jobs/:jobId/cancel')
  cancelArticleParseJob(@Req() req: any, @Param('id') id: string, @Param('jobId') jobId: string) {
    return this.svc.cancelArticleParseJob(id, jobId, { userId: this.risk.userIdForRequest(req, id) });
  }

  @UseGuards(CollectRiskGuard)
  @Post('article-parse/jobs/:jobId/retry-failed')
  retryArticleParseJob(@Req() req: any, @Param('id') id: string, @Param('jobId') jobId: string) {
    return this.svc.retryArticleParseJob(id, jobId, { userId: this.risk.userIdForRequest(req, id) });
  }

  /** 保存解析文章进选题池/素材：只收链接（服务端重解析）或 job_id（按 job 结果），防重复 */
  @UseGuards(CollectRiskGuard)
  @Post('article-parse/save')
  saveParsedArticles(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveParsedArticles(id, body ?? {}, { userId: this.risk.userIdForRequest(req, id) });
  }

  /** 封面代理：服务端拉取并缓存，浏览器不直连会过期的平台签名直链 */
  @Get(':sid/cover')
  async cover(@Param('id') id: string, @Param('sid') sid: string, @Res() res: Response) {
    const { buffer, type } = await this.svc.cover(id, sid);
    res.setHeader('content-type', type);
    res.setHeader('content-length', String(buffer.length));
    res.setHeader('cache-control', 'public, max-age=604800');
    res.end(buffer);
  }

  /** 定时同步状态：上次/下次同步明示，不做实时假象（字段全下划线） */
  @Get('collect/schedule-status')
  collectScheduleStatus(@Param('id') id: string) { return this.topicSchedule.status(id); }

  /** 已保存的采集规则 + 通道状态：筛选抽屉打开时回显，和按规则采集读同一份 */
  @Get('collect/rules')
  collectRules(@Param('id') id: string) { return this.svc.collectRules(id); }

  /** 立即保存采集规则（只改本工作台 collect_rules，不动平台清单） */
  @Put('collect/rules')
  saveCollectRules(@Param('id') id: string, @Body() body: any) {
    return this.svc.saveCollectRules(id, body ?? {});
  }

  /** 统一详情（平台内容组件）：完整 PlatformContent，含 images/blocks/author/stats/completeness */
  @Get(':sid/detail')
  detailUnified(@Param('id') id: string, @Param('sid') sid: string) {
    return this.svc.detailUnified(id, sid);
  }

  /** 补采详情：completeness 非 full 时后端 enrich 回填（公众号 parse / 小红书详情），前端原按钮 loading */
  @UseGuards(CollectRiskGuard)
  @Post(':sid/enrich')
  enrich(@Req() req: any, @Param('id') id: string, @Param('sid') sid: string, @Body() body: any) {
    // force=true 只来自用户显式点「重新补采」；点开自动补采不带 force，永不落付费通道
    return this.svc.enrichDetail(id, sid, {
      userId: this.risk.userIdForRequest(req, id), force: body?.force === true,
    });
  }

  @Get(':sid')
  detail(@Param('id') id: string, @Param('sid') sid: string) { return this.svc.detailUnified(id, sid); }

  /** 手动粘贴正文回填（公众号验证拦路）：preview_only 只预览不落库，确认才写；工作台归属由全局守卫+service 双查 */
  @Post(':sid/manual-paste')
  manualPaste(@Param('id') id: string, @Param('sid') sid: string, @Body() body: any) {
    return this.svc.manualPaste(id, sid, body ?? {});
  }

  /**
   * 批量加入/移出素材库（幂等设定，不翻转）：body {ids, saved, saved_from?}，
   * 返回 {updated, saved}，updated=真改状态条数。声明在 :sid/save 之前防被吞。
   */
  @Post('batch-save')
  batchSave(@Param('id') id: string, @Body() body: { ids?: string[]; saved?: boolean; saved_from?: string }) {
    return this.svc.batchSetSaved(
      Array.isArray(body?.ids) ? body.ids : [], id, body?.saved === true, body?.saved_from,
    );
  }

  /**
   * 加入/移出素材库：body 带 saved 走幂等设定 {saved, saved_from?}，
   * 无 body 走旧 toggle 兼容。返回 {saved, saved_at, saved_from}。
   */
  @Post(':sid/save')
  save(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Body() body?: { saved?: boolean; saved_from?: string },
  ) {
    if (typeof body?.saved === 'boolean') {
      const r = this.svc.setSaved(sid, id, body.saved, body.saved_from);
      return { saved: r.saved, saved_at: r.saved_at, saved_from: r.saved_from };
    }
    const row: any = this.svc.toggleSave(sid, id, body?.saved_from);
    return {
      saved: Boolean(row.saved),
      saved_at: row.saved_at ?? null,
      saved_from: row.saved_from ?? null,
    };
  }

  @Post(':sid/extract/quote')
  extractQuote(@Body() body: any) { return this.svc.extractQuote(body); }

  @Post(':sid/extract')
  extract(@Param('id') id: string, @Param('sid') sid: string, @Body() body: any) {
    return this.svc.extract(id, sid, body?.seconds ?? 300);
  }

  /** 文案分析：钩子 / 结构节奏 / 价值内核 / 评论需求 */
  @Post(':sid/analysis/copy')
  analyzeCopy(@Param('id') id: string, @Param('sid') sid: string) {
    return this.svc.analyzeCopy(id, sid);
  }

  /** 选题拆解：从这条素材衍生可拍切口 */
  @Post(':sid/analysis/angles')
  analyzeAngles(@Param('id') id: string, @Param('sid') sid: string, @Body() body: any) {
    return this.svc.analyzeAngles(id, sid, body ?? {});
  }

  /**
   * 已经跑过的分析结果；没跑过返回 null。
   * `?mode=viral|hotspot` 可选：选题拆解按模式取最近一份，不带就取最近一份。
   */
  @Get(':sid/analysis/:kind')
  analysis(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Param('kind') kind: string,
    @Query('mode') mode?: string,
  ) {
    return this.svc.analysis(id, sid, kind, mode ? String(mode) : undefined);
  }

  /** 批量提取全文：一次排队多条，前端不用逐条点 */
  @Post('extract/batch')
  extractBatch(@Param('id') id: string, @Body() body: { source_ids?: string[]; seconds?: number }) {
    return this.svc.extractBatch(id, Array.isArray(body?.source_ids) ? body.source_ids : [], body?.seconds ?? 1800);
  }

  @Post('topics/quote')
  topicsQuote() { return this.svc.topicsQuote(); }

  @Post('topics')
  topics(@Param('id') id: string) { return this.svc.topics(id); }

  /** 采集免费报价（恒 0）；IP 黑名单同样拦截采集接口 */
  @UseGuards(CollectRiskGuard)
  @Post('collect/quote')
  collectQuote(@Param('id') id: string, @Body() body: any) { return this.svc.collectQuote(id, body); }

  /** 发起采集：风控守卫查 IP 黑名单 + 账号/IP 限流；用量记账带 IP/用户归属 */
  @UseGuards(CollectRiskGuard)
  @Post('collect')
  collect(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.collect(id, body, {
      ip: this.risk.clientIp(req),
      userId: this.risk.userIdForRequest(req, id),
    });
  }
}
