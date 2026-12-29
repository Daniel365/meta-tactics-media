import { Module } from '@nestjs/common';
import { SourcesController } from './sources.controller';
import { SourcesService } from './sources.service';
import { SourceAnalysisService } from './source-analysis.service';
import { SourcesAnalysisService } from './sources-analysis.service';
import { TopicCollectScheduleService } from './topic-collect-schedule.service';
import { BillingModule } from '../billing/billing.module';
import { TasksModule } from '../tasks/tasks.module';
import { VideoIntelModule } from '../video-intel/video-intel.module';
import { CollectModule } from '../collect/collect.module';

/**
 * VideoIntelModule 只为拿到预览接口里的评论样本（文案分析的「评论需求」段）。
 * 单向依赖：sources → video-intel，video-intel 不认识 sources，不存在循环。
 *
 * shunchi 上游（UpstreamProxyService）与 Apify 适配器已从 providers 移除：
 * 采集与封面统一走 genesis-gateway（docs/COLLECT_GATEWAY_MIGRATION.md）。
 */
@Module({
  imports: [BillingModule, TasksModule, VideoIntelModule, CollectModule],
  controllers: [SourcesController],
  providers: [SourcesService, SourceAnalysisService, SourcesAnalysisService, TopicCollectScheduleService],
  exports: [SourcesService, TopicCollectScheduleService],
})
export class SourcesModule {}
