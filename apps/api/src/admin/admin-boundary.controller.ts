import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard, RequirePermission } from './admin.guard';
import { AdminService, type AdminInfo } from './admin.service';
import { AdminBoundaryService } from './admin-boundary.service';

/**
 * 边界项 B 组后台接口（/api/admin/*）：合规规则库 + 帮助手册内容。
 * 独立新文件，不进 admin-ops.controller.ts（共享文件由协调者集成）；
 * 注册方式：AdminModule controllers 加 AdminBoundaryController、
 * providers 加 AdminBoundaryService（见 CHANGES.md 集成片段）。
 * 类级 AdminGuard + 每接口显式权限点，写操作统一审计。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminBoundaryController {
  constructor(
    private readonly adminSvc: AdminService,
    private readonly boundary: AdminBoundaryService,
  ) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  private audit(req: any, action: string, target: string, detail: unknown = '') {
    this.adminSvc.audit(this.admin(req).id, action, target, detail);
  }

  /* ================= 合规规则库 ================= */

  @RequirePermission('compliance:read')
  @Get('compliance/rules')
  listComplianceRules(@Query() query: any) {
    return this.boundary.listComplianceRules(query ?? {});
  }

  @RequirePermission('compliance:write')
  @Post('compliance/rules')
  createComplianceRule(@Req() req: any, @Body() body: any) {
    const result = this.boundary.createComplianceRule(body ?? {});
    this.audit(req, 'compliance:create', result.rule.id, {
      category: result.rule.category,
      label: result.rule.label,
      level: result.rule.level,
      is_regex: result.rule.is_regex,
      reason: body?.reason ?? '',
    });
    return result;
  }

  @RequirePermission('compliance:write')
  @Put('compliance/rules/:id')
  updateComplianceRule(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const result = this.boundary.updateComplianceRule(id, body ?? {});
    this.audit(req, 'compliance:update', id, {
      category: result.rule.category,
      label: result.rule.label,
      level: result.rule.level,
      enabled: result.rule.enabled,
      reason: body?.reason ?? '',
    });
    return result;
  }

  /** 启停（自定义 + 内置覆盖）body {enabled, reason?} */
  @RequirePermission('compliance:write')
  @Post('compliance/rules/:id/enabled')
  setComplianceRuleEnabled(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const enabled = body?.enabled !== false;
    const result = this.boundary.setComplianceRuleEnabled(id, enabled, this.admin(req).id);
    this.audit(req, enabled ? 'compliance:enable' : 'compliance:disable', id, { reason: body?.reason ?? '' });
    return result;
  }

  /** 内置规则改命中动作 body {level: block|warn|info|null, reason?} */
  @RequirePermission('compliance:write')
  @Post('compliance/rules/:id/level')
  setBuiltinLevel(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const level = body?.level ? String(body.level) : null;
    const result = this.boundary.setBuiltinLevel(id, level, this.admin(req).id);
    this.audit(req, 'compliance:builtin_level', id, { level, reason: body?.reason ?? '' });
    return result;
  }

  @RequirePermission('compliance:write')
  @Delete('compliance/rules/:id')
  deleteComplianceRule(@Req() req: any, @Param('id') id: string, @Query('reason') reason?: string) {
    const result = this.boundary.deleteComplianceRule(id);
    this.audit(req, 'compliance:delete', id, { label: result.deleted.label, reason: reason ?? '' });
    return result;
  }

  /* ================= 帮助手册内容 ================= */

  @RequirePermission('help:read')
  @Get('help-contents')
  listHelpContents(@Query() query: any) {
    return this.boundary.listHelpContents(query ?? {});
  }

  @RequirePermission('help:write')
  @Post('help-contents')
  createHelpContent(@Req() req: any, @Body() body: any) {
    const result = this.boundary.createHelpContent(body ?? {});
    this.audit(req, 'help:create', result.item.id, {
      kind: result.item.kind,
      title: result.item.title,
      enabled: result.item.enabled,
      reason: body?.reason ?? '',
    });
    return result;
  }

  @RequirePermission('help:write')
  @Put('help-contents/:id')
  updateHelpContent(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const result = this.boundary.updateHelpContent(id, body ?? {});
    this.audit(req, 'help:update', id, {
      kind: result.item.kind,
      title: result.item.title,
      enabled: result.item.enabled,
      sort_order: result.item.sort_order,
      reason: body?.reason ?? '',
    });
    return result;
  }

  @RequirePermission('help:write')
  @Delete('help-contents/:id')
  deleteHelpContent(@Req() req: any, @Param('id') id: string, @Query('reason') reason?: string) {
    const result = this.boundary.deleteHelpContent(id);
    this.audit(req, 'help:delete', id, { title: result.deleted.title, reason: reason ?? '' });
    return result;
  }
}
