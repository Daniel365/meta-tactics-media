import { Global, Module } from '@nestjs/common';
import { TtsController } from './tts.controller';
import { TtsService } from './tts.service';
import { AuthModule } from '../auth/auth.module';

/**
 * 音色中心。Global 是因为 production / mcp / agentic 三处都要注入它取默认音色，
 * 做成全局模块免得各模块反复 import。
 */
@Global()
@Module({
  imports: [AuthModule],
  controllers: [TtsController],
  providers: [TtsService],
  exports: [TtsService],
})
export class TtsModule {}
