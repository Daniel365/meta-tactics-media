import { Global, Module } from '@nestjs/common';
import { DynamicConfigService } from './dynamic-config.service';

/**
 * 动态配置中心（全局）：支付 / 分佣 / 会员等新模块直接注入
 * DynamicConfigService 读点分键配置，无需逐个模块 imports。
 * 依赖 StorageService（StorageModule 已 @Global）。
 */
@Global()
@Module({
  providers: [DynamicConfigService],
  exports: [DynamicConfigService],
})
export class ConfigCenterModule {}
