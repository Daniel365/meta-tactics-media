import { Body, Controller, Delete, Get, Param, Post, Put, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { ModelsService } from './models.service';

/**
 * 我的模型（用户端供应商卡）：BYOK 供应商 + 本地桥接卡 + 平台只读。
 * owner 一律服务端按 metadream_sid 推导，请求体里的 owner/workspace 忽略。
 */
@Controller('my/models')
export class MyModelsController {
  constructor(
    private readonly svc: ModelsService,
    private readonly auth: AuthService,
  ) {}

  private requireUser(req: Request): string {
    const uid = this.auth.userIdForSid(sessionCandidates(req, 'user'));
    if (!uid) throw new UnauthorizedException('请先登录后再管理我的模型');
    return uid;
  }

  @Get('instances')
  async instances(@Req() req: Request) {
    return this.svc.myInstances(this.requireUser(req));
  }

  @Post('instances')
  create(@Req() req: Request, @Body() body: any) {
    return this.svc.createMyInstance(this.requireUser(req), body ?? {});
  }

  @Put('instances/:id')
  update(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.svc.updateMyInstance(this.requireUser(req), id, body ?? {});
  }

  @Get('instances/:id/delete-preview')
  preview(@Req() req: Request, @Param('id') id: string) {
    return this.svc.myInstanceDeletePreview(this.requireUser(req), id);
  }

  @Delete('instances/:id')
  remove(@Req() req: Request, @Param('id') id: string) {
    return this.svc.deleteMyInstance(this.requireUser(req), id);
  }

  @Get('templates')
  templates(@Req() req: Request) {
    this.requireUser(req);
    return this.svc.providerTemplates();
  }

  @Post('detect-protocol')
  detect(@Req() req: Request, @Body() body: any) {
    return this.svc.detectProtocol(this.requireUser(req), body ?? {});
  }

  @Post('test')
  test(@Req() req: Request, @Body() body: any) {
    return this.svc.testMyProvider(this.requireUser(req), body ?? {});
  }

  @Post('discover') 
  discover(@Req() req: Request, @Body() body: any) {
    return this.svc.discoverMy(this.requireUser(req), body ?? {});
  }

  @Post('instances/:id/probe')
  probe(@Req() req: Request, @Param('id') id: string) {
    return this.svc.probeMyInstance(this.requireUser(req), id);
  }
}
