import {
  Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req,
} from '@nestjs/common';
import { PersonalAgentService } from './agent.service';

/**
 * 个人 Agent 新 API（字段全下划线）：/api/agent/*
 * 旧 /api/assistant/* 与 /api/copilot/agent/* 保留兼容（后者 deprecated）。
 * 身份只认会话，预算/价格/权限后端定，不信前端与模型。
 */
@Controller('agent')
export class AgentController {
  constructor(private readonly svc: PersonalAgentService) {}

  @Post('messages')
  messages(@Req() req: any, @Body() body: any = {}) {
    return this.svc.postMessage(req, body ?? {});
  }

  @Get('conversation')
  conversation(@Req() req: any, @Query() query: any = {}) {
    return this.svc.conversation(req, query ?? {});
  }

  @Get('today')
  today(@Req() req: any) {
    return this.svc.today(req);
  }

  @Get('tasks')
  tasks(@Req() req: any, @Query('status') status?: string, @Query('limit') limit?: string) {
    const principal = this.svc.principalFromReq(req);
    return this.svc.listTasks(principal, { status, limit: Number(limit) || undefined });
  }

  @Get('tasks/:id')
  task(@Req() req: any, @Param('id') id: string, @Query('detail') detail?: string) {
    return this.svc.getTask(req, id, detail ?? 'detail');
  }

  @Post('tasks/:id/cancel')
  cancelTask(@Req() req: any, @Param('id') id: string) {
    return this.svc.cancelTask(req, id);
  }

  @Post('tasks/:id/pause')
  pauseTask(@Req() req: any, @Param('id') id: string) {
    return this.svc.pauseTask(req, id);
  }

  @Post('tasks/:id/retry')
  retryTask(@Req() req: any, @Param('id') id: string) {
    return this.svc.retryTask(req, id);
  }

  /** client 工具回填验真：{ step_id, ok, result?, error? } */
  @Post('tasks/:id/client-result')
  clientResult(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.clientResult(req, id, body ?? {});
  }

  @Get('inbox')
  inbox(@Req() req: any, @Query('status') status?: string, @Query('limit') limit?: string) {
    const principal = this.svc.principalFromReq(req);
    return this.svc.listInbox(principal, { status, limit: Number(limit) || undefined });
  }

  @Post('inbox/:id/decide')
  decideInbox(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.decideInbox(req, id, body ?? {});
  }

  @Get('memories')
  memories(@Req() req: any, @Query() query: any = {}) {
    return this.svc.listMemories(req, query ?? {});
  }

  @Post('memories')
  createMemory(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createMemory(req, body ?? {});
  }

  @Patch('memories/:id')
  updateMemory(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.updateMemory(req, id, body ?? {});
  }

  @Delete('memories/:id')
  deleteMemory(@Req() req: any, @Param('id') id: string) {
    return this.svc.deleteMemory(req, id);
  }

  @Get('goals')
  goals(@Req() req: any) {
    return this.svc.listGoals(this.svc.principalFromReq(req));
  }

  @Post('goals')
  createGoal(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createGoal(req, body ?? {});
  }

  @Patch('goals/:id')
  updateGoal(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.updateGoal(req, id, body ?? {});
  }

  @Get('schedules')
  schedules(@Req() req: any) {
    return this.svc.listSchedules(this.svc.principalFromReq(req));
  }

  @Post('schedules')
  createSchedule(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createSchedule(req, body ?? {});
  }

  @Patch('schedules/:id')
  updateSchedule(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.updateSchedule(req, id, body ?? {});
  }

  @Get('authorizations')
  authorizations(@Req() req: any) {
    return this.svc.getAuthorizations(req);
  }

  @Put('authorizations')
  putAuthorizations(@Req() req: any, @Body() body: any = {}) {
    return this.svc.putAuthorizations(req, body ?? {});
  }

  @Post('pause')
  pause(@Req() req: any, @Body() body: any = {}) {
    return this.svc.pause(req, body ?? {});
  }

  /** P2 闭环：复盘回写候选偏好 + 下周计划建议 */
  @Post('review/writeback')
  reviewWriteback(@Req() req: any, @Body() body: any = {}) {
    return this.svc.reviewWriteback(req, body ?? {});
  }
}
