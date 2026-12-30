import { Module } from '@nestjs/common';
import { AnalysisController, AdminAnalysisController } from './analysis.controller';
import { AnalysisService } from './analysis.service';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';

/**
 * 用户授权分析工作流：系统能力不是插件，消费全部连接器与系统数据。
 * 用户端独立「我的画像」页 + 助手对话触发；管理端只看聚合数。
 */
@Module({
  imports: [AuthModule, BillingModule, KnowledgeModule],
  controllers: [AnalysisController, AdminAnalysisController],
  providers: [AnalysisService],
  exports: [AnalysisService],
})
export class AnalysisModule {}
