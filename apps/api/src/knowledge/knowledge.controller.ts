import {
  Body, Controller, Delete, Get, Param, Post, Put, Req, UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { KnowledgeService } from './knowledge.service';

/**
 * 知识库对接 HTTP 入口（用户端连接中心）：接口全下划线、owner 隔离。
 * 鉴权沿用现有模式：metadream_sid 解析真实用户，未登录 401；
 * 权限分级与审计在服务层强制，控制器只做身份解析与转发。
 */
@Controller('knowledge')
export class KnowledgeController {
  constructor(
    private readonly svc: KnowledgeService,
    private readonly auth: AuthService,
  ) {}

  private requireUser(req: Request): string {
    const uid = this.auth.userIdForSid(sessionCandidates(req, 'user'));
    if (!uid) throw new UnauthorizedException('请先登录后再使用知识库连接');
    return uid;
  }

  @Get('connectors')
  list(@Req() req: Request) {
    return this.svc.listConnectors(this.requireUser(req));
  }

  @Put('connectors/:provider')
  update(@Req() req: Request, @Param('provider') provider: string, @Body() body: any) {
    return this.svc.updateConnector(this.requireUser(req), provider, body ?? {});
  }

  @Delete('connectors/:provider')
  disconnect(@Req() req: Request, @Param('provider') provider: string) {
    return this.svc.disconnect(this.requireUser(req), provider);
  }

  @Post('obsidian/folders')
  folders(@Req() req: Request, @Body() body: any) {
    return this.svc.obsidianFolders(this.requireUser(req), String(body?.vault_path ?? ''));
  }

  @Post(':provider/search')
  search(@Req() req: Request, @Param('provider') provider: string, @Body() body: any) {
    return this.svc.search(this.requireUser(req), provider, body ?? {});
  }

  @Post(':provider/import')
  importItem(@Req() req: Request, @Param('provider') provider: string, @Body() body: any) {
    return this.svc.importItem(this.requireUser(req), provider, body ?? {});
  }

  @Post(':provider/export')
  exportItem(@Req() req: Request, @Param('provider') provider: string, @Body() body: any) {
    return this.svc.exportItem(this.requireUser(req), provider, body ?? {});
  }
}
