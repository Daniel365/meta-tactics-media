import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { RiskService } from './risk.service';

/**
 * 采集接口风控守卫：挂在 sources 的 collect / collect-quote 上。
 * - IP 黑名单（risk_punishments ip_blacklist）一律 403；
 * - 账号/IP 限流只对真正发起采集的 POST …/collect 计数拦截（429），
 *   报价等只读接口不占限流额度。
 */
@Injectable()
export class CollectRiskGuard implements CanActivate {
  constructor(private readonly risk: RiskService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    if (req?.method === 'OPTIONS') return true;
    const url = String(req?.originalUrl ?? req?.url ?? '').split('?')[0];
    const workspaceId = String(req?.params?.id ?? '');
    const isCollectRun = req?.method === 'POST' && /\/sources\/collect$/.test(url);
    this.risk.assertCollectAllowed(req, workspaceId, isCollectRun);
    return true;
  }
}
