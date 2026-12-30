import { Module } from '@nestjs/common';
import { AssistantController, AdminAssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AgentController } from './agent.controller';
import { PersonalAgentService } from './agent.service';
import { AgentPlanner } from './agent-planner';
import { SkillModule } from '../skills/skill.module';
import { WritingModule } from '../writing/writing.module';
import { CoverModule } from '../cover/cover.module';
import { ProductionModule } from '../production/production.module';
import { SourcesModule } from '../sources/sources.module';
import { RepurposeModule } from '../repurpose/repurpose.module';
import { ReviewModule } from '../review/review.module';
import { TasksModule } from '../tasks/tasks.module';
import { PublishModule } from '../publish/publish.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { AnalysisModule } from '../analysis/analysis.module';

/**
 * AI 助手 P0 内核模块：双端共用状态机/注册表/报价，身份与工具 surface 隔离；
 * 写步骤真生成复用现有业务服务（选题采集/成稿/成片/封面/一稿多吃/复盘），
 * 扣费与幂等都在业务层，助手只做编排、预算闸门与确认。
 */
@Module({
  imports: [
    WritingModule, CoverModule, ProductionModule, SourcesModule,
    RepurposeModule, ReviewModule, TasksModule, PublishModule, SkillModule, KnowledgeModule,
    AnalysisModule,
  ],
  controllers: [AssistantController, AdminAssistantController, AgentController],
  providers: [AssistantService, AgentPlanner, PersonalAgentService],
  exports: [AssistantService, AgentPlanner, PersonalAgentService],
})
export class AssistantModule {}
