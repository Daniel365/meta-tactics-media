import { Global, Module } from '@nestjs/common';
import { ContentRepository } from './content.repository';

/**
 * 统一流水线内容域全局模块：ContentRepository 封装两张新表的所有读写，
 * 供 writing / production / cover / repurpose / publish / review / pipeline 共用。
 */
@Global()
@Module({
  providers: [ContentRepository],
  exports: [ContentRepository],
})
export class ContentModule {}
