import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AssistantService } from './assistant.service';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';

/** 用户端创作助手 P0：/api/assistant/*，身份只认 sid，陪跑默认、发布只预览 */
@Controller('assistant')
export class AssistantController {
  constructor(private readonly svc: AssistantService) {}

  @Get('context')
  context(@Req() req: any, @Query('workspaceId') workspaceId?: string) {
    return this.svc.contextPack(this.svc.principalFromReq('user', req), workspaceId ?? '');
  }

  @Post('runs')
  createRun(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createRun(this.svc.principalFromReq('user', req), body ?? {});
  }

  @Get('runs')
  listRuns(@Req() req: any) {
    return { runs: this.svc.listRuns(this.svc.principalFromReq('user', req)) };
  }

  @Get('runs/:id')
  getRun(@Req() req: any, @Param('id') id: string, @Query('detail') detail?: string) {
    return this.svc.getRun(
      this.svc.principalFromReq('user', req), id, detail === 'summary' ? 'summary' : 'detail');
  }

  /** client 工具回填验真（兼容入口，新 API 见 /agent/tasks/:id/client-result） */
  @Post('runs/:id/steps/:stepId/client-result')
  clientResult(@Req() req: any, @Param('id') id: string, @Param('stepId') stepId: string, @Body() body: any = {}) {
    return this.svc.submitClientResult(this.svc.principalFromReq('user', req), id, stepId, body ?? {});
  }

  @Get('runs/:id/events')
  events(@Req() req: any, @Param('id') id: string, @Query('since') since?: string) {
    return { events: this.svc.eventsSince(this.svc.principalFromReq('user', req), id, Number(since) || 0) };
  }

  @Post('runs/:id/cancel')
  cancel(@Req() req: any, @Param('id') id: string) {
    return this.svc.cancelRun(this.svc.principalFromReq('user', req), id);
  }

  @Post('runs/:id/steps/:stepId/confirm')
  confirmStep(@Req() req: any, @Param('id') id: string, @Param('stepId') stepId: string, @Body() body: any = {}) {
    return this.svc.confirmStep(this.svc.principalFromReq('user', req), id, stepId, body?.approved === true);
  }

  @Post('confirmations/:id/decide')
  decide(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.decideConfirmation(this.svc.principalFromReq('user', req), id, body ?? {});
  }

  /** 回答澄清卡：{ answers: { [key]: value }, version? }，CAS 先到先得 */
  @Post('confirmations/:id/answer')
  answer(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.answerClarification(this.svc.principalFromReq('user', req), id, body ?? {});
  }

  /** 失败步骤重试（等价 confirmStep approved=true，attempt+1 换幂等键） */
  @Post('runs/:id/steps/:stepId/retry')
  retryStep(@Req() req: any, @Param('id') id: string, @Param('stepId') stepId: string) {
    return this.svc.confirmStep(this.svc.principalFromReq('user', req), id, stepId, true);
  }

  @Get('preferences')
  preferences(@Req() req: any) {
    return { preferences: this.svc.listPreferences(this.svc.principalFromReq('user', req)) };
  }

  @Post('preferences')
  setPreference(@Req() req: any, @Body() body: any = {}) {
    return this.svc.setPreference(this.svc.principalFromReq('user', req), body?.key, body?.value);
  }

  /** P1 项目记忆：显式写入才记（不偷学），按本人/工作台隔离，可查可删 */
  @Get('memory')
  listMemory(@Req() req: any, @Query('workspaceId') workspaceId?: string, @Query('scope') scope?: string) {
    return { memories: this.svc.listMemory(this.svc.principalFromReq('user', req), { workspaceId, scope }) };
  }

  @Post('memory')
  createMemory(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createMemory(this.svc.principalFromReq('user', req), body ?? {});
  }

  @Delete('memory/:id')
  deleteMemory(@Req() req: any, @Param('id') id: string) {
    return this.svc.deleteMemory(this.svc.principalFromReq('user', req), id);
  }

  /** P1 子 agent-as-tools：五专家目录（只读建议，不写业务/不发布/不扣费） */
  @Get('subagents')
  subagents(@Req() req: any) {
    return this.svc.listSubagents(this.svc.principalFromReq('user', req));
  }

  @Delete('preferences/:key')
  deletePreference(@Req() req: any, @Param('key') key: string) {
    return this.svc.deletePreference(this.svc.principalFromReq('user', req), key);
  }
}

/** 管理端助手 P0：/api/admin/assistant/*，只读巡检/研判 + 退分提议闭环 */
@Controller('admin/assistant')
@UseGuards(AdminGuard)
export class AdminAssistantController {
  constructor(private readonly svc: AssistantService) {}

  @RequirePermission()
  @Get('context')
  context(@Req() req: any) {
    return this.svc.contextPack(this.svc.principalFromReq('admin', req));
  }

  @RequirePermission()
  @Get('inspect')
  inspect(@Req() req: any) {
    this.svc.principalFromReq('admin', req);
    return (this.svc.contextPack(this.svc.principalFromReq('admin', req)) as any).aggregates;
  }

  @RequirePermission()
  @Get('failures')
  failures(@Req() req: any) {
    this.svc.principalFromReq('admin', req);
    return this.svc.adminFailures();
  }

  @RequirePermission()
  @Get('credits-scan')
  creditsScan(@Req() req: any) {
    this.svc.principalFromReq('admin', req);
    return this.svc.adminCreditsScan();
  }

  @RequirePermission('admin-plugins:write')
  @Post('refund/:proposalId/dry-run')
  refundDryRun(@Req() req: any, @Param('proposalId') proposalId: string) {
    return this.svc.refundDryRun(this.svc.principalFromReq('admin', req), proposalId);
  }

  @RequirePermission()
  @Post('runs')
  createRun(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createRun(this.svc.principalFromReq('admin', req), body ?? {});
  }

  @RequirePermission()
  @Get('runs/:id')
  getRun(@Req() req: any, @Param('id') id: string) {
    return this.svc.getRun(this.svc.principalFromReq('admin', req), id);
  }

  @RequirePermission()
  @Get('runs/:id/events')
  events(@Req() req: any, @Param('id') id: string, @Query('since') since?: string) {
    return { events: this.svc.eventsSince(this.svc.principalFromReq('admin', req), id, Number(since) || 0) };
  }

  @RequirePermission()
  @Post('runs/:id/cancel')
  cancel(@Req() req: any, @Param('id') id: string) {
    return this.svc.cancelRun(this.svc.principalFromReq('admin', req), id);
  }

  @RequirePermission('admin-plugins:write')
  @Post('confirmations/:id/decide')
  decide(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.decideConfirmation(this.svc.principalFromReq('admin', req), id, body ?? {});
  }

  /** 单步确认/跳过（管理端陪跑）：{ approved: boolean }，与 decide 同为写权限 */
  @RequirePermission('admin-plugins:write')
  @Post('runs/:id/steps/:stepId/confirm')
  confirmStep(@Req() req: any, @Param('id') id: string, @Param('stepId') stepId: string, @Body() body: any = {}) {
    return this.svc.confirmStep(this.svc.principalFromReq('admin', req), id, stepId, body?.approved === true);
  }

  /** 失败步骤重试：service 无 retryStep，等价 confirmStep approved=true（同用户端，attempt+1 换幂等键） */
  @RequirePermission('admin-plugins:write')
  @Post('runs/:id/steps/:stepId/retry')
  retryStep(@Req() req: any, @Param('id') id: string, @Param('stepId') stepId: string) {
    return this.svc.confirmStep(this.svc.principalFromReq('admin', req), id, stepId, true);
  }

  /** 回答澄清卡（管理端计划缺参时）：{ answers: { [key]: value }, version? } */
  @RequirePermission()
  @Post('confirmations/:id/answer')
  answer(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.answerClarification(this.svc.principalFromReq('admin', req), id, body ?? {});
  }
}
