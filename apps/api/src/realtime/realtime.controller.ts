import {
  Body, Controller, Get, Param, Post, Query, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { RealtimeService } from './realtime.service';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { StorageService } from '../storage/storage.service';
import { randomBytes } from 'node:crypto';
import { USER_COOKIE, USER_SESSION_TTL_MS, sessionCandidates } from '../common/session-cookie';

/** 用户端通知中心：落库为准，socket 只加速；未登录 401 不回落演示账号 */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly realtime: RealtimeService) {}

  private userId(req: any, res?: any): string {
    // 新名 metadream_sid 优先、旧名 sid 仅 DB 有效才认并在 res 上补写新名；
    // cookie-parser 未挂/代理改写时从原始头兜底，避免已登录却通知 401
    const principal = this.realtime.resolveUserSession(sessionCandidates(req, 'user'), res);
    if (!principal) throw new UnauthorizedException('请先登录');
    return principal.id;
  }

  @Get()
  list(@Req() req: any, @Res({ passthrough: true }) res: any, @Query('limit') limit?: string) {
    return this.realtime.listNotifications('user', this.userId(req, res), Number(limit) || 50);
  }

  @Get('unread')
  unread(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return { count: this.realtime.unreadCount('user', this.userId(req, res)) };
  }

  @Post('read')
  read(@Req() req: any, @Res({ passthrough: true }) res: any, @Body() body: { ids?: string[] } = {}) {
    return this.realtime.markNotificationsRead('user', this.userId(req, res), body?.ids);
  }
}

/**
 * 扫码登录票据：桌面端建票据 → /ticket namespace watch 状态 →
 * 已登录设备（或微信回调）confirm → 桌面端单次 exchange 换 metadream_sid cookie。
 * 票据 5 分钟过期、单次兑换，匿名通道只推状态不带任何账号数据。
 */
@Controller('auth/ticket')
export class TicketController {
  constructor(
    private readonly realtime: RealtimeService,
    private readonly db: StorageService,
  ) {}

  @Post()
  create(@Body() body: { kind?: string } = {}) {
    return this.realtime.createTicket(body?.kind || 'wechat_login');
  }

  @Get(':id')
  status(@Param('id') id: string) {
    const row = this.realtime.ticketStatus(id);
    return row ? { ticket: id, status: row.status } : { ticket: id, status: 'not_found' };
  }

  /** 已登录用户确认扫码（手机端/微信回调落点） */
  @Post(':id/confirm')
  confirm(@Param('id') id: string, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const principal = this.realtime.resolveUserSession(sessionCandidates(req, 'user'), res);
    if (!principal) throw new UnauthorizedException('请先登录');
    return { ok: this.realtime.confirmTicket(id, principal.id) };
  }

  /** 桌面端兑换：确认后单次换会话 cookie（30 天，与登录一致） */
  @Post(':id/exchange')
  exchange(@Param('id') id: string, @Res({ passthrough: true }) res: any) {
    const userId = this.realtime.consumeTicket(id);
    if (!userId) throw new UnauthorizedException('票据未确认或已失效，请重新扫码');
    const sid = randomBytes(16).toString('hex');
    const now = new Date();
    const exp = new Date(now.getTime() + USER_SESSION_TTL_MS);
    this.db.run(
      'INSERT OR REPLACE INTO sessions (sid,user_id,created_at,expires_at) VALUES (?,?,?,?)',
      sid, userId, now.toISOString(), exp.toISOString(),
    );
    res?.cookie?.(USER_COOKIE, sid, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: USER_SESSION_TTL_MS });
    return { ok: true, user_id: userId };
  }
}

/** 管理端实时面：在线/设备/踢下线/调度注册表/管理员通知 */
@Controller('admin/realtime')
@UseGuards(AdminGuard)
export class AdminRealtimeController {
  constructor(private readonly realtime: RealtimeService) {}

  @RequirePermission('system:read')
  @Get('presence')
  presence() {
    return this.realtime.presence();
  }

  @RequirePermission('system:write')
  @Post('kick')
  kick(@Body() body: { kind?: string; principal_id?: string; reason?: string } = {}) {
    const kind = body?.kind === 'admin' ? 'admin' : 'user';
    return this.realtime.kickPrincipal(kind, String(body?.principal_id ?? ''), body?.reason || 'admin_kick');
  }

  @RequirePermission('system:read')
  @Get('scheduler')
  scheduler() {
    return { tasks: this.realtime.listTasks() };
  }

  @RequirePermission('system:write')
  @Post('scheduler/:id/run')
  runTask(@Param('id') id: string) {
    return this.realtime.runTask(id, 'manual');
  }

  @RequirePermission('system:write')
  @Post('scheduler/:id/toggle')
  toggleTask(@Param('id') id: string, @Body() body: { enabled?: boolean } = {}) {
    return this.realtime.setTaskEnabled(id, !!body?.enabled);
  }

  @RequirePermission()
  @Get('notifications')
  notifications(@Req() req: any, @Query('limit') limit?: string) {
    return this.realtime.listNotifications('admin', req.admin.id, Number(limit) || 50);
  }

  @RequirePermission()
  @Post('notifications/read')
  readNotifications(@Req() req: any, @Body() body: { ids?: string[] } = {}) {
    return this.realtime.markNotificationsRead('admin', req.admin.id, body?.ids);
  }

  /** 当前管理员会话有效期（顶栏倒计时数据源，socket 连接即推同一值） */
  @RequirePermission()
  @Get('session')
  session(@Req() req: any, @Res({ passthrough: true }) res: any) {
    const principal = this.realtime.resolveAdminSession(sessionCandidates(req, 'admin'), res);
    return {
      expires_at: principal?.expiresAt ?? null,
      online: this.realtime.isOnline('admin', req.admin.id),
    };
  }
}
