import { Module } from '@nestjs/common';
import { SkillController } from './skill.controller';
import { SkillService } from './skill.service';
import { SkillImportService } from './skill-import.service';
import { AuthModule } from '../auth/auth.module';

/** 由主代理在 app.module.ts imports 中注册；本模块不依赖 StorageService，内存 store 即可。 */
@Module({
  imports: [AuthModule],
  controllers: [SkillController],
  providers: [SkillService, SkillImportService],
  exports: [SkillService, SkillImportService],
})
export class SkillModule {}
