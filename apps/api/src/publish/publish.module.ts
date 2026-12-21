import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { RepurposeModule } from '../repurpose/repurpose.module';
import { ReviewModule } from '../review/review.module';
import { PublishController } from './publish.controller';
import { PublishPublicController } from './publish.public.controller';
import { AdminFingerprintController } from './admin-fingerprint.controller';
import { PublishService } from './publish.service';
import { FingerprintService } from './fingerprint.service';

@Module({
  imports: [AuthModule, WorkspacesModule, RepurposeModule, ReviewModule],
  controllers: [PublishController, PublishPublicController, AdminFingerprintController],
  providers: [PublishService, FingerprintService],
  exports: [PublishService],
})
export class PublishModule {}
