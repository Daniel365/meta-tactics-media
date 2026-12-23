import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, RequirePermission } from './admin.guard';
import type { AdminInfo } from './admin.service';
import { AdminPluginsService } from './admin-plugins.service';

/**
 * 管理端插件（/api/admin/admin-plugins）：管理员自己装的管理插件。
 * 不是用户插件管控——用户插件中心在 3100，管理端不管用户插件。
 * 读 admin-plugins:read，写/运行/安装 admin-plugins:write（默认仅超管）。
 */
@Controller('admin/admin-plugins')
@UseGuards(AdminGuard)
export class AdminPluginsController {
  constructor(private readonly svc: AdminPluginsService) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  @RequirePermission('admin-plugins:read')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermission('admin-plugins:write')
  @Post('github/preview')
  githubPreview(@Req() req: any, @Body() body: any) {
    return this.svc.githubPreview(this.admin(req).id, body ?? {});
  }

  @RequirePermission('admin-plugins:write')
  @Post('github/install')
  githubInstall(@Req() req: any, @Body() body: any) {
    return this.svc.githubInstall(this.admin(req).id, body ?? {});
  }

  @RequirePermission('admin-plugins:write')
  @Post('proposals/:id/decide')
  decide(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.decideProposal(this.admin(req).id, id, body ?? {});
  }

  @RequirePermission('admin-plugins:write')
  @Post(':id/toggle')
  toggle(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.toggle(this.admin(req).id, id, body?.enabled === true);
  }

  @RequirePermission('admin-plugins:write')
  @Post(':id/confirm')
  confirm(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.confirm(this.admin(req).id, id, body ?? {});
  }

  @RequirePermission('admin-plugins:write')
  @Post(':id/config')
  config(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveConfig(this.admin(req).id, id, body ?? {});
  }

  @RequirePermission('admin-plugins:write')
  @Post(':id/run')
  run(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.run(this.admin(req).id, id, String(body?.action ?? ''));
  }
}
