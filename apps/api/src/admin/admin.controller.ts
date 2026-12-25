import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AdminService, type AdminInfo } from './admin.service';
import { sessionCandidates } from '../common/session-cookie';
import { AdminGuard, AdminPublic, RequirePermission } from './admin.guard';
import { DynamicConfigService } from '../config-center/dynamic-config.service';

/**
 * 管理员后台接口（全局前缀 api 之下，即 /api/admin/*）。
 * 类级 AdminGuard 全覆盖：除登录公开外，每个接口必须显式标注权限，
 * 未标注默认 403（见 admin.guard.ts）。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly config: DynamicConfigService,
  ) {}

  /**
   * 初始化状态（未登录可查，但 service 内限本机 loopback + 本机 Host/Origin，
   * 远程返回 403，不泄露是否未初始化）。登录页据此自动引导到 /setup。
   */
  @AdminPublic()
  @Get('setup/status')
  setupStatus(@Req() req: any) {
    return this.adminService.setupStatus(req);
  }

  /**
   * 初始化首个超级管理员：仅未初始化 + 本机开放，完成后锁定（重复 409），
   * 限频与审计在 service 内。成功后不发会话，前端跳登录页用新密码登录。
   */
  @AdminPublic()
  @Post('setup')
  initializeAdmin(
    @Req() req: any,
    @Body() body: { username?: string; email?: string; password?: string; confirm_password?: string; confirmPassword?: string },
  ) {
    return this.adminService.initializeAdmin(req, body ?? {});
  }

  /** 管理员登录：写 httpOnly cookie metadream_admin_sid */
  @AdminPublic()
  @Post('auth/login')
  login(
    @Body() body: { username?: string; email?: string; identifier?: string; password?: string },
    @Res({ passthrough: true }) res: any,
  ) {
    // 登录标识兼容三字段：identifier 优先，其次 username（可填邮箱），再 email
    const identifier = body?.identifier ?? body?.username ?? body?.email ?? '';
    return this.adminService.login(identifier, body?.password ?? '', res);
  }

  @RequirePermission()
  @Post('auth/logout')
  logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.adminService.logout(sessionCandidates(req, 'admin'), res);
  }

  /** 当前管理员 + 权限点 + 可见菜单（初始密码未改时也可访问，供前端引导改密） */
  @RequirePermission()
  @Get('auth/me')
  me(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.adminService.me(sessionCandidates(req, 'admin'), res);
  }

  @RequirePermission()
  @Post('auth/password')
  changePassword(
    @Req() req: any,
    @Body() body: { old_password?: string; new_password?: string; oldPassword?: string; newPassword?: string },
  ) {
    return this.adminService.changePassword(
      sessionCandidates(req, 'admin'),
      body?.old_password ?? body?.oldPassword ?? '',
      body?.new_password ?? body?.newPassword ?? '',
    );
  }

  /* --------------------------- 动态配置中心 --------------------------- */

  /** 全量配置（分组、敏感脱敏、configured / 来源标记） */
  @RequirePermission('config:read')
  @Get('configs')
  listConfigs() {
    return this.config.listForAdmin();
  }

  /** 写一项配置，body {value, reason}；key 含点分命名空间，路由 param 原样传入 */
  @RequirePermission('config:write')
  @Put('configs/:key')
  setConfig(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { value?: unknown; reason?: string },
  ) {
    if (!body || !('value' in body)) throw new BadRequestException('缺少 value');
    const admin = req.admin as AdminInfo;
    const result = this.config.set(key, body.value, admin.username, body.reason ?? '');
    // result.value 对敏感项已是掩码，可安全进审计
    this.adminService.audit(admin.id, 'config:update', key, {
      reason: body.reason ?? '',
      value: result.value,
      version: result.version,
    });
    return { ok: true, ...result };
  }

  @RequirePermission('config:read')
  @Get('configs/:key/versions')
  configVersions(@Param('key') key: string) {
    return this.config.versions(key);
  }

  /** 回滚到指定版本，body {version}；敏感项不可回滚（版本表只存掩码） */
  @RequirePermission('config:write')
  @Post('configs/:key/rollback')
  rollbackConfig(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { version?: number; reason?: string },
  ) {
    const admin = req.admin as AdminInfo;
    const result = this.config.rollback(key, Number(body?.version), admin.username);
    this.adminService.audit(admin.id, 'config:rollback', key, {
      to_version: Number(body?.version),
      reason: body?.reason ?? '',
      version: result.version,
    });
    return { ok: true, ...result };
  }
}
