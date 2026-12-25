import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from './session-cookie';

/**
 * 工作台归属守卫（全局）。
 * 只管 /api/workspaces/:id 形式；按 cookie metadream_sid 解析真实用户（旧名 sid 仅 DB 有效才认并迁移），
 * 未登录回落 DEMO_USER_ID，保证老演示流程照常可用。
 */
@Injectable()
export class WorkspaceGuard implements CanActivate {
  constructor(private readonly db: StorageService, private readonly auth: AuthService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    if (req?.method === 'OPTIONS') return true;

    const url = String(req?.originalUrl ?? req?.url ?? '').split('?')[0];
    const m = url.match(/\/api\/workspaces\/([^/]+)/);
    if (!m) return true;

    const id = decodeURIComponent(m[1]);
    if (id === 'templates') return true;

    const res = ctx.switchToHttp().getResponse();
    const userId = this.auth.userIdForSid(sessionCandidates(req, 'user'), res);
    const owned = this.db.get(
      'SELECT 1 FROM members WHERE workspace_id = ? AND user_id = ? LIMIT 1',
      id,
      userId,
    );
    if (!owned) throw new ForbiddenException('无权访问该工作台');
    return true;
  }
}
