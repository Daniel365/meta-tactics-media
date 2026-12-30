import {
  Body, CallHandler, Controller, Delete, ExecutionContext, Get, HttpException, NestInterceptor,
  Param, Post, Put, Query, Req, UnauthorizedException, UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable, catchError, throwError } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { KnowledgeError } from './knowledge-core';
import { KnowledgeService } from './knowledge.service';

/**
 * KnowledgeError 是纯逻辑层错误（带 status），Nest 不认识会一律 500。
 * 控制器层统一映射为 HttpException：400/403/404 等原样透传，空查询不再 500。
 */
class KnowledgeErrorInterceptor implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(catchError((e: any) => throwError(() =>
      e instanceof KnowledgeError ? new HttpException(e.message, e.status) : e)));
  }
}

/**
 * 知识库对接 HTTP 入口（用户端连接中心）：接口全下划线、owner 隔离。
 * 鉴权沿用现有模式：metadream_sid 解析真实用户，未登录 401；
 * 权限分级与审计在服务层强制，控制器只做身份解析与转发。
 */
@Controller('knowledge')
@UseInterceptors(KnowledgeErrorInterceptor)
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

  /* P1 个人索引 / 检索 / 引用（0 积分，owner 隔离） */
  @Get('index/status')
  indexStatus(@Req() req: Request) {
    return this.svc.indexStatus(this.requireUser(req));
  }

  @Post('index/rebuild')
  rebuildIndex(@Req() req: Request, @Body() body: any) {
    return this.svc.rebuildIndex(this.requireUser(req), body?.provider || undefined);
  }

  @Post('index/search')
  searchIndex(@Req() req: Request, @Body() body: any) {
    return this.svc.searchIndex(this.requireUser(req), body ?? {});
  }

  @Post('index/cited-draft')
  citedDraft(@Req() req: Request, @Body() body: any) {
    return this.svc.citedDraft(this.requireUser(req), body ?? {});
  }

  @Get('index/citations/:contentId')
  citations(@Req() req: Request, @Param('contentId') contentId: string) {
    return this.svc.listCitations(this.requireUser(req), contentId);
  }

  @Get('index/topic-cross')
  topicCross(@Req() req: Request, @Query('workspace_id') workspaceId: string) {
    return this.svc.topicCross(this.requireUser(req), String(workspaceId ?? ''));
  }

  @Post('index/repurpose')
  repurposeFromIndex(@Req() req: Request, @Body() body: any) {
    return this.svc.repurposeFromIndex(this.requireUser(req), body ?? {});
  }

  /* 回写规则 P0 */
  @Get('write-rules')
  listWriteRules(@Req() req: Request) {
    return this.svc.listWriteRules(this.requireUser(req));
  }

  @Post('write-rules')
  createWriteRule(@Req() req: Request, @Body() body: any) {
    return this.svc.createWriteRule(this.requireUser(req), body ?? {});
  }

  @Post('write-rules/preview')
  previewWriteRule(@Req() req: Request, @Body() body: any) {
    return this.svc.previewWriteRule(this.requireUser(req), body ?? {});
  }

  @Put('write-rules/:id')
  updateWriteRule(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.svc.updateWriteRule(this.requireUser(req), id, body ?? {});
  }

  @Delete('write-rules/:id')
  deleteWriteRule(@Req() req: Request, @Param('id') id: string) {
    return this.svc.deleteWriteRule(this.requireUser(req), id);
  }

  @Post('write-rules/:id/trial')
  trialWrite(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.svc.trialWrite(this.requireUser(req), id, body ?? {});
  }

  @Get('write-rules/records/list')
  listWriteRecords(@Req() req: Request, @Query('rule_id') ruleId?: string) {
    return this.svc.listWriteRecords(this.requireUser(req), ruleId || undefined);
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
