import {
  Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { StorageService } from '../storage/storage.service';
import { sessionCandidates } from '../common/session-cookie';
import { AnalysisService } from './analysis.service';

/**
 * 用户授权分析工作流 HTTP 入口（用户端）：字段全下划线、owner 隔离。
 * 管理端只有聚合数接口（admin/analysis/aggregate），不可见画像内容。
 */
@Controller('analysis')
export class AnalysisController {
  constructor(
    private readonly svc: AnalysisService,
    private readonly auth: AuthService,
  ) {}

  private requireUser(req: Request): string {
    // realUserId 不回落演示账号：画像是个人数据，匿名绝不落到演示用户头上
    const uid = this.auth.realUserId(sessionCandidates(req, 'user'));
    if (!uid) throw new UnauthorizedException('请先登录后再使用分析工作流');
    return uid;
  }

  @Get('state')
  state(@Req() req: Request) {
    return this.svc.state(this.requireUser(req));
  }

  @Put('settings')
  updateSettings(@Req() req: Request, @Body() body: any) {
    return this.svc.updateSettings(this.requireUser(req), body ?? {});
  }

  @Post('runs')
  startRun(@Req() req: Request, @Body() body: any) {
    return this.svc.startRun(this.requireUser(req), body ?? {});
  }

  @Get('runs')
  listRuns(@Req() req: Request, @Query('limit') limit?: string) {
    return this.svc.listRuns(this.requireUser(req), Number(limit) || 20);
  }

  @Get('runs/:id')
  getRun(@Req() req: Request, @Param('id') id: string) {
    return this.svc.getRun(this.requireUser(req), id);
  }

  @Post('runs/:id/cancel')
  cancelRun(@Req() req: Request, @Param('id') id: string) {
    return this.svc.cancelRun(this.requireUser(req), id);
  }

  @Get('profile')
  profile(@Req() req: Request) {
    return this.svc.listProfile(this.requireUser(req));
  }

  @Put('profile/:id')
  updateProfile(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.svc.updateProfileItem(this.requireUser(req), id, body ?? {});
  }

  @Delete('profile/:id')
  deleteProfile(@Req() req: Request, @Param('id') id: string) {
    return this.svc.deleteProfileItem(this.requireUser(req), id);
  }

  @Post('profile/clear')
  clearProfile(@Req() req: Request) {
    return this.svc.clearProfile(this.requireUser(req));
  }

  @Get('profile/export')
  exportProfile(@Req() req: Request, @Query('format') format?: string) {
    return this.svc.exportProfile(this.requireUser(req), format === 'json' ? 'json' : 'markdown');
  }

  @Get('briefs/latest')
  latestBrief(@Req() req: Request) {
    return { brief: this.svc.latestBrief(this.requireUser(req)) };
  }

  @Get('briefs')
  briefs(@Req() req: Request, @Query('limit') limit?: string) {
    return this.svc.listBriefs(this.requireUser(req), Number(limit) || 10);
  }

  @Post('briefs/:id/topics/:topic_key/join-library')
  joinTopic(
    @Req() req: Request, @Param('id') id: string,
    @Param('topic_key') topicKey: string, @Body() body: any,
  ) {
    return this.svc.joinTopicToLibrary(this.requireUser(req), id, topicKey, body ?? {});
  }

  @Post('briefs/:id/topics/:topic_key/ignore')
  ignoreTopic(@Req() req: Request, @Param('id') id: string, @Param('topic_key') topicKey: string) {
    return this.svc.ignoreTopic(this.requireUser(req), id, topicKey);
  }

  @Put('weekly')
  weekly(@Req() req: Request, @Body() body: any) {
    return this.svc.updateWeekly(this.requireUser(req), body ?? {});
  }

  @Post('assistant/trigger')
  assistantTrigger(@Req() req: Request, @Body() body: any) {
    return this.svc.assistantTrigger(this.requireUser(req), body ?? {});
  }

  @Post('assistant/confirmations/:id/decide')
  decideConfirmation(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.svc.decideAssistantConfirmation(this.requireUser(req), id, body ?? {});
  }

  @Post('writeback')
  writeback(@Req() req: Request) {
    return this.svc.writebackProfile(this.requireUser(req));
  }

  @Get('plugins/:plugin_id/profile-access')
  pluginAccess(@Req() req: Request, @Param('plugin_id') pluginId: string) {
    return this.svc.pluginProfileAccess(this.requireUser(req), pluginId);
  }

  @Put('plugins/:plugin_id/profile-access')
  setPluginAccess(@Req() req: Request, @Param('plugin_id') pluginId: string, @Body() body: any) {
    return this.svc.setPluginProfileGrant(this.requireUser(req), pluginId, body?.enabled === true);
  }

  @Get('plugins/:plugin_id/profile')
  pluginProfile(@Req() req: Request, @Param('plugin_id') pluginId: string) {
    return this.svc.readProfileForPlugin(this.requireUser(req), pluginId);
  }

  @Get('audit')
  audit(@Req() req: Request, @Query('limit') limit?: string) {
    return this.svc.listAudit(this.requireUser(req), Number(limit) || 50);
  }
}

/** 管理端聚合数（只数不看内容）：管理员鉴权沿用 admin 会话 */
@Controller('admin/analysis')
export class AdminAnalysisController {
  constructor(
    private readonly svc: AnalysisService,
    private readonly db: StorageService,
  ) {}

  @Get('aggregate')
  aggregate(@Req() req: Request) {
    let adminId = '';
    for (const candidate of sessionCandidates(req, 'admin')) {
      const row: any = this.db.get(
        'SELECT admin_id,expires_at FROM admin_sessions WHERE sid=?', candidate.value);
      if (row && (!row.expires_at || row.expires_at > new Date().toISOString())) {
        adminId = String(row.admin_id);
        break;
      }
    }
    if (!adminId) throw new UnauthorizedException('请先以管理员登录');
    return this.svc.adminAggregate();
  }
}
