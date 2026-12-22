import { Global, Module } from '@nestjs/common';
import { RiskService } from './risk.service';
import { AdminRiskController, RiskWebhookController } from './risk.controller';
import { CollectRiskGuard } from './collect-risk.guard';

/**
 * 风控处罚接收模块（全局）：sources 采集守卫/用量记账、后台告警页共用。
 * 依赖 Storage（全局）、DynamicConfig（全局）、AdminService（AdminModule 全局）。
 */
@Global()
@Module({
  controllers: [AdminRiskController, RiskWebhookController],
  providers: [RiskService, CollectRiskGuard],
  exports: [RiskService, CollectRiskGuard],
})
export class RiskModule {}
