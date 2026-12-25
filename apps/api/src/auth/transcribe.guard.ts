import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { sessionCandidates } from '../common/session-cookie';

/**
 * 转写接口登录守卫：音频是用户隐私数据，匿名请求一律 401。
 * 用 auth.status() 区分真实登录态与演示回落（userIdForSid 会把匿名回落 DEMO_USER_ID，不能用来判登录）。
 */
@Injectable()
export class TranscribeGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    if (req?.method === 'OPTIONS') return true;
    const res = ctx.switchToHttp().getResponse();
    if (!this.auth.status(sessionCandidates(req, 'user'), res).authenticated) {
      throw new UnauthorizedException('请先登录后再使用语音转写');
    }
    return true;
  }
}
