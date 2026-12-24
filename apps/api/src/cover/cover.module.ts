import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { CoverController } from './cover.controller';
import { CoverService } from './cover.service';
import { BillingModule } from '../billing/billing.module';
import { TasksModule } from '../tasks/tasks.module';
import { PublishModule } from '../publish/publish.module';

@Module({ imports: [BillingModule, TasksModule, WorkspacesModule, PublishModule], controllers: [CoverController], providers: [CoverService], exports: [CoverService] })
export class CoverModule {}
