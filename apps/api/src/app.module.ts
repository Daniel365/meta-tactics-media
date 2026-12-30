import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { WorkspaceGuard } from './common/workspace.guard';
import { StorageModule } from './storage/storage.module';
import { ContentModule } from './content/content.module';
import { ImageStoreModule } from './image-store/image-store.module';
import { PipelineModule } from './pipeline/pipeline.module';
import { ModelsModule } from './models/models.module';
import { TtsModule } from './tts/tts.module';
import { DigitalHumanModule } from './digital-human/digital-human.module';
import { AiModule } from './common/ai.module';
import { AuthModule } from './auth/auth.module';
import { PasswordResetModule } from './password-reset/password-reset.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { BillingModule } from './billing/billing.module';
import { ReferralModule } from './referral/referral.module';
import { SourcesModule } from './sources/sources.module';
import { IntakeModule } from './intake/intake.module';
import { WritingModule } from './writing/writing.module';
import { RepurposeModule } from './repurpose/repurpose.module';
import { CoverModule } from './cover/cover.module';
import { ReviewModule } from './review/review.module';
import { TasksModule } from './tasks/tasks.module';
import { SettingsModule } from './settings/settings.module';
import { CollectModule } from './collect/collect.module';
import { VideoIntelModule } from './video-intel/video-intel.module';
import { BenchmarkModule } from './benchmark/benchmark.module';
import { SystemModule } from './system/system.module';
import { PluginModule } from './plugins/plugin.module';
import { ProductionModule } from './production/production.module';
import { PublishModule } from './publish/publish.module';
import { LibraryModule } from './library/library.module';
import { ResourcesModule } from './resources/resources.module';
import { SkillModule } from './skills/skill.module';
import { ComplianceModule } from './compliance/compliance.module';
import { AgenticModule } from './agentic/agentic.module';
import { AssistantModule } from './assistant/assistant.module';
import { AssistantP2Module } from './assistant-p2/assistant-p2.module';
import { TraceModule } from './trace';
import { McpModule } from './mcp/mcp.module';
import { DomainEventsModule } from './common/domain-events';
import { RealtimeModule } from './realtime/realtime.module';
import { ConfigCenterModule } from './config-center/config-center.module';
import { AdminModule } from './admin/admin.module';
import { PaymentModule } from './payment/payment.module';
import { RiskModule } from './risk/risk.module';
import { UserAssetsModule } from './user-assets/user-assets.module';
import { KnowledgeModule } from './knowledge/knowledge.module';
import { AnalysisModule } from './analysis/analysis.module';

@Module({
  imports: [
    StorageModule,
    DomainEventsModule,
    ConfigCenterModule,
    RealtimeModule,
    AdminModule,
    PaymentModule,
    // 风控处罚接收：全局，sources 采集守卫/用量与后台告警页共用
    RiskModule,
    ContentModule,
    // 图片转存自有存储（全局）：回填/公众号/继承共用，/api/images 直链
    ImageStoreModule,
    PipelineModule,
    ModelsModule,
    TtsModule,
    // 数字人：ProductionModule 要注入它校验 avatar_id，排在 Production 之前
    DigitalHumanModule,
    AiModule,
    AuthModule,
    // 忘记密码邮箱找回（用户端 + 管理端共用令牌体系）
    PasswordResetModule,
    WorkspacesModule,
    BillingModule,
    ReferralModule,
    SourcesModule,
    IntakeModule,
    WritingModule,
    RepurposeModule,
    CoverModule,
    ReviewModule,
    TasksModule,
    SettingsModule,
    // SystemModule 必须排在 VideoIntel/Benchmark 之前：
    // 它提供全局的 ConfigService，后两者构造时要用
    SystemModule,
    CollectModule,
    VideoIntelModule,
    BenchmarkModule,
    PluginModule,
    ProductionModule,
    PublishModule,
    LibraryModule,
    ResourcesModule,
    SkillModule,
    ComplianceModule,
    UserAssetsModule,
    // 知识库对接 P0（Obsidian/飞书/ima）：用户端连接中心后端，owner 隔离，管理端不可见
    KnowledgeModule,
    // 用户授权分析工作流：独立授权+范围树+五步+画像简报，管理端只看聚合数
    AnalysisModule,
    AgenticModule,
    AssistantModule,
    AssistantP2Module,
    TraceModule,
    McpModule,
  ],
  providers: [
    WorkspaceGuard,
    {
      provide: APP_GUARD,
      useExisting: WorkspaceGuard,
    },
  ],
})
export class AppModule {}
