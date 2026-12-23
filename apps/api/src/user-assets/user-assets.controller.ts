import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { AI_LABEL, CONSENT_TEXT, CONSENT_TEXT_VERSION, UserAssetsService } from './user-assets.service';

/**
 * 用户自加资产合规入口：
 * - 前台：授权确认后提交（pending_review）、我的资产、删除、权利人投诉（先行下架）
 * - 后台：审核队列/通过驳回下架/投诉列表（AdminGuard + compliance 权限点）
 * AI 标识随资产下发（ai_label），成片链路据此强制渲染，不可关闭。
 */
@Controller()
export class UserAssetsController {
  constructor(
    private readonly svc: UserAssetsService,
    private readonly auth: AuthService,
  ) {}

  private userId(req: any): string {
    const sid = req?.cookies?.sid ?? cookieOf(req, 'sid');
    return this.auth.requireUserId(sid);
  }

  @Get('user-assets/consent')
  consent() {
    return { version: CONSENT_TEXT_VERSION, text: CONSENT_TEXT, ai_label: AI_LABEL };
  }

  @Post('user-assets')
  create(@Req() req: any, @Body() body: any) {
    return this.svc.create(this.userId(req), body, {
      ip: String(req?.ip ?? req?.socket?.remoteAddress ?? ''),
      userAgent: String(req?.headers?.['user-agent'] ?? ''),
    });
  }

  @Get('user-assets')
  listMine(@Req() req: any) {
    return { items: this.svc.listMine(this.userId(req)) };
  }

  @Delete('user-assets/:id')
  remove(@Req() req: any, @Param('id') id: string) {
    return this.svc.removeMine(this.userId(req), id);
  }

  /** 投诉入口不要求登录（权利人可能非用户），但必须留联系方式与理由 */
  @Post('user-assets/:id/complaint')
  complain(@Param('id') id: string, @Body() body: any) {
    return this.svc.complain(id, body);
  }

  @UseGuards(AdminGuard)
  @RequirePermission('compliance:read')
  @Get('admin/user-assets')
  adminQueue(@Query('status') status?: string) {
    return { items: this.svc.adminQueue(status ?? 'pending_review') };
  }

  @UseGuards(AdminGuard)
  @RequirePermission('compliance:write')
  @Post('admin/user-assets/:id/review')
  adminReview(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.adminReview(String(req?.admin?.id ?? ''), id, body);
  }

  @UseGuards(AdminGuard)
  @RequirePermission('compliance:read')
  @Get('admin/asset-complaints')
  adminComplaints(@Query('status') status?: string) {
    return { items: this.svc.adminComplaints(status ?? 'open') };
  }
}

function cookieOf(req: any, name: string): string | undefined {
  const header = String(req?.headers?.cookie ?? '');
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}
