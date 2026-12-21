import { Global, Module, forwardRef } from '@nestjs/common';
import { SystemController } from './system.controller';
import { ConfigService } from './config.service';
import { CatalogService } from './catalog.service';
import { ScheduleService } from './schedule.service';
import { VideoIntelModule } from '../video-intel/video-intel.module';
import { BenchmarkModule } from '../benchmark/benchmark.module';
import { AiModule } from '../common/ai.module';
import { CollectModule } from '../collect/collect.module';
import { AdminModule } from '../admin/admin.module';

/**
 * @Global：ConfigService 被 AiService / UpstreamProxyService / ApifyDouyinAdapter
 * 跨模块依赖。如果只在 SystemModule 里 export，那些模块必须逐个 import 它，
 * 漏一个就会静默拿不到配置（@Optional 注入 null 后回落 process.env）。
 * 设为全局模块可以彻底避免这种「改了一个模块忘了另一个」的坑。
 */
@Global()
@Module({
  // forwardRef：VideoIntel/Benchmark 通过全局模块拿到 ConfigService，
  // 而 ScheduleService 又要反过来调它们，形成环
  imports: [
    // CollectModule 不依赖 SystemModule，直接 import 即可，无需 forwardRef
    CollectModule,
    AdminModule,
    forwardRef(() => VideoIntelModule),
    forwardRef(() => BenchmarkModule),
    AiModule,
  ],
  controllers: [SystemController],
  providers: [ConfigService, CatalogService, ScheduleService],
  exports: [ConfigService, CatalogService, ScheduleService],
})
export class SystemModule {}
