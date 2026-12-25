import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { AuthService } from './auth.service';
import { sessionCandidates } from '../common/session-cookie';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /**
   * 当前身份 + 当前工作台（优先 ?ws= / cookie wsid）。
   * 会话 cookie 新名 metadream_sid 优先、旧名 sid 仅 DB 有效才认，
   * 认旧名或滑动续期时在 res 上补写新名（不清旧名以免踢网关）。
   */
  @Get('me')
  me(@Req() req: any, @Res({ passthrough: true }) res: any) {
    const preferred = req.query?.ws || req.cookies?.wsid;
    return this.auth.me(sessionCandidates(req, 'user'), preferred, res);
  }

  @Get('status')
  status(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.status(sessionCandidates(req, 'user'), res);
  }

  /** 邮箱登录即注册 */
  @Post('email/login')
  emailLogin(@Body() body: { email?: string; password?: string; ref?: string }, @Res({ passthrough: true }) res: any) {
    return this.auth.emailLogin(body, res);
  }

  /** 微信登录即注册（演示：前端生成 code，服务端派生稳定 openid） */
  @Post('wechat/login')
  wechatLogin(@Body() body: { code?: string; ref?: string }, @Res({ passthrough: true }) res: any) {
    return this.auth.wechatLogin(body, res);
  }

  @Post('workspace')
  switchWorkspace(@Body() body: { workspace_id: string }, @Res({ passthrough: true }) res: any) {
    const id = String(body?.workspace_id ?? '');
    res.cookie?.('wsid', id, { httpOnly: false, sameSite: 'lax', path: '/' });
    return { ok: true, workspace_id: id };
  }

  /**
   * 邮箱登录。必须把 res 传下去：session 是靠 res.cookie('metadream_sid') 落地的，
   * 漏了 res 就会「登录返回 201 拿到了 sid，但浏览器没收到 Cookie」——
   * 表现为登录成功却立刻被踢回 /login，刷新一次就丢登录态。
   */
  @Post('login')
  login(@Body() body: { email: string; password?: string }, @Res({ passthrough: true }) res: any) {
    return this.auth.login(body.email, body.password, res);
  }

  @Post('logout')
  logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    // 只清新名 metadream_sid（旧名 sid 仅当其值等于当前会话才清，见 AuthService.logout），
    // 避免把网关 3300 的 sid 登录态一并踢掉
    res.clearCookie?.('wsid', { path: '/' });
    return this.auth.logout(sessionCandidates(req, 'user'), res);
  }

  @Get('wechat/status')
  wechatStatus(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.wechatStatus(sessionCandidates(req, 'user'), res);
  }

  @Post('wechat/qrcode')
  wechatQrcode(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.wechatBindQrcode(sessionCandidates(req, 'user'), res);
  }

  @Post('wechat/bind')
  wechatBind(@Req() req: any, @Body() body: { token?: string }, @Res({ passthrough: true }) res: any) {
    return this.auth.wechatBind(sessionCandidates(req, 'user'), body, res);
  }

  @Post('wechat/unbind')
  wechatUnbind(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.auth.wechatUnbind(sessionCandidates(req, 'user'), res);
  }
}
