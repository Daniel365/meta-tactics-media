import { Body, Controller, Get, HttpCode, Optional, Post, Req, UseGuards } from '@nestjs/common';
import { PasswordResetService, requestIp } from './password-reset.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { AdminGuard, AdminPublic } from '../admin/admin.guard';

/**
 * 忘记密码接口（全局前缀 api 之下）：
 * - 用户端：POST /api/auth/password/forgot、POST /api/auth/password/reset、
 *   GET /api/auth/password/reset-status（邮件是否已配置，供找回页明示）
 * - 管理端：POST /api/admin/auth/password/forgot、POST /api/admin/auth/password/reset、
 *   GET /api/admin/auth/password/reset-status
 * 管理端三接口标 @AdminPublic（未登录可达），其余 admin 接口仍走 AdminGuard。
 * 申请接口防枚举恒定响应、限流与审计都在 PasswordResetService 内。
 */

interface ForgotBody {
  email?: string;
}

interface ResetBody {
  token?: string;
  new_password?: string;
  confirm_password?: string;
  password?: string;
}

@Controller('auth/password')
export class UserPasswordResetController {
  constructor(
    private readonly resetService: PasswordResetService,
    @Optional() private readonly config?: DynamicConfigService,
  ) {}

  @Get('reset-status')
  status() {
    return this.resetService.status('user');
  }

  @HttpCode(200)
  @Post('forgot')
  forgot(@Req() req: any, @Body() body: ForgotBody) {
    return this.resetService.forgot('user', body?.email, requestIp(req, this.config));
  }

  @HttpCode(200)
  @Post('reset')
  reset(@Req() req: any, @Body() body: ResetBody) {
    return this.resetService.reset('user', body ?? {}, requestIp(req, this.config));
  }
}

@Controller('admin/auth/password')
@UseGuards(AdminGuard)
export class AdminPasswordResetController {
  constructor(
    private readonly resetService: PasswordResetService,
    @Optional() private readonly config?: DynamicConfigService,
  ) {}

  @AdminPublic()
  @Get('reset-status')
  status() {
    return this.resetService.status('admin');
  }

  @AdminPublic()
  @HttpCode(200)
  @Post('forgot')
  forgot(@Req() req: any, @Body() body: ForgotBody) {
    return this.resetService.forgot('admin', body?.email, requestIp(req, this.config));
  }

  @AdminPublic()
  @HttpCode(200)
  @Post('reset')
  reset(@Req() req: any, @Body() body: ResetBody) {
    return this.resetService.reset('admin', body ?? {}, requestIp(req, this.config));
  }
}
