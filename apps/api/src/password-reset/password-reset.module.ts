import { Module } from '@nestjs/common';
import { MailService } from './mail.service';
import { PasswordResetService } from './password-reset.service';
import {
  AdminPasswordResetController,
  UserPasswordResetController,
} from './password-reset.controller';

/**
 * 忘记密码邮箱找回模块：用户端 + 管理端共用令牌/限流/审计体系。
 * Storage / DynamicConfig / AdminService 均为 @Global，直接注入。
 */
@Module({
  controllers: [UserPasswordResetController, AdminPasswordResetController],
  providers: [MailService, PasswordResetService],
  exports: [MailService, PasswordResetService],
})
export class PasswordResetModule {}
