import { Module } from '@nestjs/common';
import { ConfigCenterModule } from '../config-center/config-center.module';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { WechatAdapter } from './wechat.adapter';
import { AlipayAdapter } from './alipay.adapter';

/**
 * 支付组件模块。集成方需：
 * 1. 在 AppModule imports 中加入 PaymentModule；
 * 2. 保证 DynamicConfigService 由 ConfigCenterModule 提供并导出；
 * 3. 保证 DomainEventsService（../common/domain-events）可注入
 *    （建议做成 @Global 模块，或在本模块 imports 其所属模块）——
 *    未接线时 Nest 启动会因无法解析 PaymentController 依赖而直接报错，
 *    这是故意的：宁可启动失败，也不能回调成功却无人履约；
 * 4. StorageService 已是全局模块，无需在此 imports。
 */
@Module({
  imports: [ConfigCenterModule],
  controllers: [PaymentController],
  providers: [PaymentService, WechatAdapter, AlipayAdapter],
  exports: [PaymentService],
})
export class PaymentModule {}
