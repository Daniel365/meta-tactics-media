import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** 当前身份 + 当前工作台（优先 ?ws= / cookie wsid） */
  @Get('me')
  me(@Req() req: any) {
    const preferred = req.query?.ws || req.cookies?.wsid;
    return this.auth.me(req.cookies?.sid, preferred);
  }

  @Get('status')
  status(@Req() req: any) {
    return this.auth.status(req.cookies?.sid);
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
   * 邮箱登录。必须把 res 传下去：session 是靠 res.cookie('sid') 落地的，
   * 漏了 res 就会「登录返回 201 拿到了 sid，但浏览器没收到 Cookie」——
   * 表现为登录成功却立刻被踢回 /login，刷新一次就丢登录态。
   */
  @Post('login')
  login(@Body() body: { email: string; password?: string }, @Res({ passthrough: true }) res: any) {
    return this.auth.login(body.email, body.password, res);
  }

  @Post('logout')
  logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    res.clearCookie?.('sid', { path: '/' });
    res.clearCookie?.('wsid', { path: '/' });
    return this.auth.logout(req.cookies?.sid);
  }

  @Get('wechat/status')
  wechatStatus(@Req() req: any) {
    return this.auth.wechatStatus(req.cookies?.sid);
  }

  @Post('wechat/qrcode')
  wechatQrcode(@Req() req: any) {
    return this.auth.wechatBindQrcode(req.cookies?.sid);
  }

  @Post('wechat/bind')
  wechatBind(@Req() req: any, @Body() body: { token?: string }) {
    return this.auth.wechatBind(req.cookies?.sid, body);
  }

  @Post('wechat/unbind')
  wechatUnbind(@Req() req: any) {
    return this.auth.wechatUnbind(req.cookies?.sid);
  }
}
