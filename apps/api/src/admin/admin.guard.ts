import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ADMIN_COOKIE, AdminService, type AdminInfo } from './admin.service';

export const ADMIN_PERMISSION_KEY = 'admin:permission';
export const ADMIN_PUBLIC_KEY = 'admin:public';

/**
 * 声明接口所需权限点，如 @RequirePermission('config:write')。
 * 不带参 @RequirePermission() = 仅需登录（已登录即可，不查权限点）。
 * 完全不标注 = 默认拒绝（403），新接口忘了标注不会裸奔。
 */
export const RequirePermission = (permission?: string) =>
  SetMetadata(ADMIN_PERMISSION_KEY, permission ?? '');

/** 公开接口（仅登录接口用）：跳过管理员会话校验 */
export const AdminPublic = () => SetMetadata(ADMIN_PUBLIC_KEY, true);

/**
 * 管理员守卫：cookie admin_sid → 会话 → 权限点。
 * - 无 cookie / 会话无效：401
 * - must_change_password（初始密码未改）：仅放行改密与 me，其余 403
 * - 有权限标注：校验权限点（含 * 与 orders:* 通配）；无标注默认 403
 * 通过后把管理员信息挂到 req.admin，控制器直接取。
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly adminService: AdminService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    if (req?.method === 'OPTIONS') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(ADMIN_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const sid = req?.cookies?.[ADMIN_COOKIE] ?? this.cookieFromHeader(req);
    const admin: AdminInfo | null = this.adminService.resolveSession(sid);
    if (!admin) throw new UnauthorizedException('未登录或会话已过期');
    req.admin = admin;

    if (admin.must_change_password) {
      const path = String(req?.originalUrl ?? req?.url ?? '').split('?')[0];
      const allowed = path.includes('/admin/auth/password') || path.includes('/admin/auth/me');
      if (!allowed) {
        throw new ForbiddenException('首次登录必须先修改初始密码');
      }
      return true;
    }

    const permission = this.reflector.getAllAndOverride<string | undefined>(ADMIN_PERMISSION_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (permission === undefined) {
      throw new ForbiddenException('接口未声明权限，默认拒绝访问');
    }
    if (permission === '') return true; // 仅登录
    if (!this.adminService.hasPermission(admin.id, permission)) {
      throw new ForbiddenException(`无权限：${permission}`);
    }
    return true;
  }

  /** cookie-parser 未挂时从原始头兜底解析 admin_sid */
  private cookieFromHeader(req: any): string | undefined {
    const header = String(req?.headers?.cookie ?? '');
    for (const part of header.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === ADMIN_COOKIE) return decodeURIComponent(rest.join('='));
    }
    return undefined;
  }
}
