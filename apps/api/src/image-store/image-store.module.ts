import { Global, Module } from '@nestjs/common';
import { ImageStoreController } from './image-store.controller';
import { ImageStoreService } from './image-store.service';

/** 图片转存全局模块：sources（回填/公众号）与 repurpose（继承）共用一套。 */
@Global()
@Module({
  controllers: [ImageStoreController],
  providers: [ImageStoreService],
  exports: [ImageStoreService],
})
export class ImageStoreModule {}
