import { Module } from '@nestjs/common';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { SourcesModule } from '../sources/sources.module';
import { AuthModule } from '../auth/auth.module';

/**
 * 知识库对接 P0（Obsidian/飞书/ima）：用户插件形态、按方开启、分级授权。
 * 导入落 sources 选题池（复用 SourcesService.create 统一模型），
 * 导出回执与审计在服务层；管理端不管用户的这套。
 */
@Module({
  imports: [SourcesModule, AuthModule],
  controllers: [KnowledgeController],
  providers: [KnowledgeService],
  exports: [KnowledgeService],
})
export class KnowledgeModule {}
