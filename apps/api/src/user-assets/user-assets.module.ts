import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UserAssetsController } from './user-assets.controller';
import { UserAssetsService } from './user-assets.service';

@Module({
  imports: [AuthModule], // AdminModule 为 @Global，AdminGuard 直接可用
  controllers: [UserAssetsController],
  providers: [UserAssetsService],
  exports: [UserAssetsService],
})
export class UserAssetsModule {}
