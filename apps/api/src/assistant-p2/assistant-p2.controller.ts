import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AssistantService } from '../assistant/assistant.service';
import { AssistantP2Service } from './assistant-p2.service';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';

/**
 * AI 助手 P2 用户端：/api/assistant/p2/*
 * 插件工具开放注册 / 批量量产 / 定时选题 / 语音图像理解 / trace。
 * 身份只认 metadream_sid（复用 P0 principalFromReq），后端定价与权限。
 */
@Controller('assistant/p2')
export class AssistantP2Controller {
  constructor(
    private readonly svc: AssistantP2Service,
    private readonly assistant: AssistantService,
  ) {}

  private principal(req: any) { return this.assistant.principalFromReq('user', req); }

  @Get('context')
  context(@Req() req: any) { return this.svc.context(this.principal(req)); }

  @Get('plugin-tools')
  listPluginTools(@Req() req: any) {
    return { items: this.svc.listPluginTools(this.principal(req)) };
  }

  @Post('plugin-tools')
  registerPluginTool(@Req() req: any, @Body() body: any = {}) {
    return this.svc.registerPluginTool(this.principal(req), body?.manifest ?? body ?? {});
  }

  @Patch('plugin-tools/:id')
  setPluginToolEnabled(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.setPluginToolEnabled(this.principal(req), id, body ?? {});
  }

  @Post('plugin-tools/:id/invoke')
  invokePluginTool(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.invokePluginTool(
      this.principal(req), id, body ?? {}, String(body?.workspaceId ?? ''));
  }

  @Post('plugin-invocations/:id/decide')
  decidePluginInvocation(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.decidePluginInvocation(this.principal(req), id, body ?? {});
  }

  @Post('batches')
  createBatch(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createBatch(this.principal(req), body ?? {});
  }

  @Get('batches')
  listBatches(@Req() req: any) { return { batches: this.svc.listBatches(this.principal(req)) }; }

  @Get('batches/:id')
  getBatch(@Req() req: any, @Param('id') id: string) {
    return this.svc.getBatch(this.principal(req), id);
  }

  @Post('batches/:id/start')
  startBatch(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.startBatch(this.principal(req), id, body ?? {});
  }

  @Post('topic-schedules')
  createTopicSchedule(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createTopicSchedule(this.principal(req), body ?? {});
  }

  @Get('topic-schedules')
  listTopicSchedules(@Req() req: any) {
    return { schedules: this.svc.listTopicSchedules(this.principal(req)) };
  }

  @Patch('topic-schedules/:id')
  setTopicSchedule(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.setTopicScheduleEnabled(this.principal(req), id, body?.enabled === true);
  }

  @Get('media/capabilities')
  mediaCapabilities(@Req() req: any) {
    this.principal(req);
    return this.svc.mediaCapabilities();
  }

  @Post('media/understand')
  mediaUnderstand(@Req() req: any, @Body() body: any = {}) {
    return this.svc.mediaUnderstand(this.principal(req), body ?? {});
  }

  @Get('trace')
  trace(@Req() req: any, @Query('run_id') runId?: string) {
    return this.svc.traceStatus(this.principal(req), runId || undefined);
  }
}

/** 管理端 P2：插件工具（admin surface 隔离）+ trace/多实例状态 */
@Controller('admin/assistant/p2')
@UseGuards(AdminGuard)
export class AdminAssistantP2Controller {
  constructor(
    private readonly svc: AssistantP2Service,
    private readonly assistant: AssistantService,
  ) {}

  private principal(req: any) { return this.assistant.principalFromReq('admin', req); }

  @RequirePermission()
  @Get('context')
  context(@Req() req: any) { return this.svc.context(this.principal(req)); }

  @RequirePermission()
  @Get('plugin-tools')
  listPluginTools(@Req() req: any) {
    return { items: this.svc.listPluginTools(this.principal(req)) };
  }

  @RequirePermission('admin-plugins:write')
  @Post('plugin-tools')
  registerPluginTool(@Req() req: any, @Body() body: any = {}) {
    return this.svc.registerPluginTool(this.principal(req), body?.manifest ?? body ?? {});
  }

  @RequirePermission('admin-plugins:write')
  @Patch('plugin-tools/:id')
  setPluginToolEnabled(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.setPluginToolEnabled(this.principal(req), id, body ?? {});
  }

  @RequirePermission()
  @Get('trace')
  trace(@Req() req: any, @Query('run_id') runId?: string) {
    return this.svc.traceStatus(this.principal(req), runId || undefined);
  }
}
