import { Body, Controller, Delete, ForbiddenException, Get, Optional, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ADMIN_COOKIE, AdminService } from '../admin/admin.service';
import type { Response } from 'express';
import { DigitalHumanService } from './digital-human.service';

/**
 * 数字人档案。挂在 /digital-humans 而不是 /workspaces/:id 下，理由和 resources 一样：
 * 数字人可以是全局的（workspace_id=''），挂工作台路径会被 WorkspaceGuard 按归属拦掉，
 * 全局形象在别的工作台就 403。记录里存 workspace_id，列表按当前工作台过滤。
 *
 * `default` / `drivers` 必须排在 `:id` 之前，否则会被当成 id='default'。
 */
@Controller('digital-humans')
export class DigitalHumanController {
  constructor(
    private readonly svc: DigitalHumanService,
    @Optional() private readonly adminSvc?: AdminService,
  ) {}

  /** 全局（workspace_id=''）条目仅管理员可改删；普通用户请求 403 */
  private assertGlobalWritable(req: any, workspaceId: string) {
    if (workspaceId) return;
    const header = String(req?.headers?.cookie ?? '');
    let sid: string | undefined = req?.cookies?.[ADMIN_COOKIE];
    if (!sid) {
      for (const part of header.split(';')) {
        const [name, ...rest] = part.trim().split('=');
        if (name === ADMIN_COOKIE) sid = decodeURIComponent(rest.join('='));
      }
    }
    const admin = this.adminSvc?.resolveSession(sid);
    if (!admin || !this.adminSvc?.hasPermission(admin.id, 'system:write')) {
      throw new ForbiddenException('平台数字人仅管理员可维护');
    }
  }

  @Get()
  list(@Query('workspace_id') ws?: string) {
    return {
      items: this.svc.list(ws ?? '').map((r) => this.svc.serialize(r)),
      platform_items: this.svc.platformList(),
    };
  }

  /** 平台数字人（网关供给，gateway_assets 同步缓存；maintenance 明示不隐藏） */
  @Get('platform')
  platform() {
    return { items: this.svc.platformList() };
  }

  /** 驱动清单 + 实时可用性：不可用的驱动前端要置灰并给出原因 */
  @Get('drivers')
  drivers() {
    return { items: this.svc.driverList() };
  }

  /* ---- 默认形象：放在 :id 之前 ---- */

  @Get('default')
  getDefault(@Query('workspace_id') ws?: string) {
    return this.svc.resolveDefault(ws ?? '');
  }

  @Put('default')
  setDefault(@Body() body: { workspace_id?: string; id?: string }) {
    return this.svc.setDefault(body?.workspace_id ?? '', body?.id ?? '');
  }

  /* ---- 图片 ---- */

  /** 平台数字人形象图（external_id）；三段路径，与 :id/image 不冲突 */
  @Get('platform/:externalId/image')
  platformImage(@Param('externalId') externalId: string, @Res() res: Response) {
    return this.svc.servePlatformImage(externalId, res);
  }

  @Get(':id/image')
  image(@Param('id') id: string, @Res() res: Response) {
    return this.svc.serveImage(id, res);
  }

  /* ---- CRUD ---- */

  @Post()
  create(@Req() req: any, @Body() body: any) {
    this.assertGlobalWritable(req, String(body?.workspace_id ?? '').trim());
    return this.svc.create(String(body?.workspace_id ?? ''), body);
  }

  @Put(':id')
  update(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const ws = this.svc.workspaceOf(id);
    if (ws !== null) this.assertGlobalWritable(req, ws);
    return this.svc.update(id, body);
  }

  @Delete(':id')
  remove(@Req() req: any, @Param('id') id: string) {
    const ws = this.svc.workspaceOf(id);
    if (ws !== null) this.assertGlobalWritable(req, ws);
    return this.svc.remove(id);
  }
}
