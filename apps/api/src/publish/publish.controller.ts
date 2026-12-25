import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { PublishService } from './publish.service';
import { FingerprintService } from './fingerprint.service';

/**
 * 发布模块（工作台内）：账号绑定 / 预检 / 发布任务。
 * 路径 /api/workspaces/:id/publish/*，由全局 WorkspaceGuard 校验成员身份。
 */
@Controller('workspaces/:id/publish')
export class PublishController {
  constructor(
    private readonly svc: PublishService,
    private readonly auth: AuthService,
    private readonly fingerprint: FingerprintService,
  ) {}

  private uid(req: Request) {
    return this.auth.userIdForSid(sessionCandidates(req, 'user'));
  }

  @Get('meta')
  meta() {
    return this.svc.meta();
  }

  @Get('accounts')
  accounts(@Param('id') id: string) {
    return this.svc.listAccounts(id);
  }

  @Post('accounts')
  bind(@Param('id') id: string, @Req() req: Request, @Body() body: any) {
    return this.svc.bindAccount(id, this.uid(req), body);
  }

  @Delete('accounts/:aid')
  unbind(@Param('id') id: string, @Param('aid') aid: string) {
    return this.svc.unbindAccount(id, aid);
  }

  @Post('preflight')
  preflight(@Param('id') id: string, @Body() body: any) {
    return this.svc.preflight(id, body);
  }

  @Post('jobs')
  createJob(@Param('id') id: string, @Req() req: Request, @Body() body: any) {
    const origin = (req.headers.origin as string | undefined) ?? (typeof body?.origin === 'string' ? body.origin : undefined);
    return this.svc.createJob(id, this.uid(req), origin, body);
  }

  @Get('jobs')
  jobs(@Param('id') id: string, @Query('limit') limit?: string) {
    return this.svc.listJobs(id, Number(limit) || 30);
  }

  @Get('jobs/:jid')
  job(@Param('id') id: string, @Param('jid') jid: string) {
    return this.svc.jobDetail(id, jid);
  }

  @Post('jobs/:jid/items')
  reportItems(@Param('id') id: string, @Param('jid') jid: string, @Body() body: any) {
    return this.svc.reportItems(id, jid, body);
  }

  /** P1：单平台 / 部分平台重试，用旧任务的来源与文案新建一条发布任务 */
  @Post('jobs/:jid/retry')
  retry(@Param('id') id: string, @Param('jid') jid: string, @Req() req: Request, @Body() body: any) {
    const origin = (req.headers.origin as string | undefined) ?? (typeof body?.origin === 'string' ? body.origin : undefined);
    return this.svc.retryJob(id, this.uid(req), origin, jid, body);
  }

  /** P1：把已绑定的发布账号登记到复盘 */
  @Post('accounts/:aid/register-review')
  registerReview(@Param('id') id: string, @Param('aid') aid: string, @Body() body: any) {
    return this.svc.registerReviewAccount(id, aid, body);
  }

  /* ------------------------------------- 指纹浏览器本地 API（AdsPower / 比特浏览器 / MoreLogin） */

  /** 读取本机指纹浏览器环境列表（vendor: adspower | bitbrowser | morelogin） */
  @Get('fingerprint/:vendor/profiles')
  fingerprintProfiles(@Param('vendor') vendor: string) {
    return this.fingerprint.profiles(vendor);
  }

  /** 启动一个环境（拉起独立指纹浏览器窗口）；传 open_url 时让新窗口直接打开本站页面 */
  @Post('fingerprint/:vendor/profiles/:pid/start')
  fingerprintStart(
    @Param('vendor') vendor: string,
    @Param('pid') pid: string,
    @Req() req: Request,
    @Body() body: any,
  ) {
    const origin = (req.headers.origin as string | undefined) ?? (typeof body?.origin === 'string' ? body.origin : undefined);
    const openUrl = typeof body?.open_url === 'string' ? body.open_url : undefined;
    return this.fingerprint.start(vendor, pid, openUrl, origin);
  }

  /** 关闭一个环境 */
  @Post('fingerprint/:vendor/profiles/:pid/stop')
  fingerprintStop(@Param('vendor') vendor: string, @Param('pid') pid: string) {
    return this.fingerprint.stop(vendor, pid);
  }
}
