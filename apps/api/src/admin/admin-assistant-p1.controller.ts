import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, RequirePermission } from './admin.guard';
import type { AdminInfo } from './admin.service';
import { AdminAssistantP1Service } from './admin-assistant-p1.service';

/**
 * AI 助手 P1 管理端接口（/api/admin/assistant/* 新增路由，与 P0
 * AdminAssistantController 同前缀共存，路由不重叠）：
 * - 配置提议：POST config-proposals（dry-run）、GET 列表/详情（operator 只读）、
 *   POST config-proposals/:id/decide（等价 CAS 确认，super_admin）、
 *   POST config-proposals/:id/confirm（decide 别名，approved 缺省 true）、
 *   POST config-proposals/:id/rollback（super_admin，幂等）。
 * - 巡检晨报：GET patrol/status、POST patrol/run-now（只读手动触发）。
 * 未登录由 AdminGuard 统一 401；权限点之外服务层再卡角色（operator 只读）。
 */
@Controller('admin/assistant')
@UseGuards(AdminGuard)
export class AdminAssistantP1Controller {
  constructor(private readonly svc: AdminAssistantP1Service) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  @RequirePermission('config:write')
  @Post('config-proposals')
  createConfigProposal(@Req() req: any, @Body() body: any = {}) {
    return this.svc.createConfigProposal(this.admin(req), body ?? {});
  }

  @RequirePermission('config:read')
  @Get('config-proposals')
  listConfigProposals(@Query('status') status?: string) {
    return this.svc.listConfigProposals(String(status ?? ''));
  }

  @RequirePermission('config:read')
  @Get('config-proposals/:id')
  getConfigProposal(@Param('id') id: string) {
    return this.svc.getConfigProposal(id);
  }

  @RequirePermission('config:write')
  @Post('config-proposals/:id/decide')
  decideConfigProposal(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.decideConfigProposal(this.admin(req), id, body ?? {});
  }

  /** 确认别名：{ version?, argsHash? }，等价 decide { approved:true } */
  @RequirePermission('config:write')
  @Post('config-proposals/:id/confirm')
  confirmConfigProposal(@Req() req: any, @Param('id') id: string, @Body() body: any = {}) {
    return this.svc.decideConfigProposal(this.admin(req), id, { ...(body ?? {}), approved: true });
  }

  @RequirePermission('config:write')
  @Post('config-proposals/:id/rollback')
  rollbackConfigProposal(@Req() req: any, @Param('id') id: string) {
    return this.svc.rollbackConfigProposal(this.admin(req), id);
  }

  @RequirePermission('admin-plugins:read')
  @Get('patrol/status')
  patrolStatus() {
    return this.svc.patrolStatus();
  }

  @RequirePermission('admin-plugins:read')
  @Post('patrol/run-now')
  patrolRunNow(@Req() req: any) {
    return this.svc.runPatrolNow(this.admin(req));
  }
}
