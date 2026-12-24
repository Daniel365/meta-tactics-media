import { Global, Module } from '@nestjs/common';
import { ConfigCenterModule } from '../config-center/config-center.module';
import { BillingModule } from '../billing/billing.module';
import { ReferralModule } from '../referral/referral.module';
import { PaymentModule } from '../payment/payment.module';
import { SkillModule } from '../skills/skill.module';
import { PluginModule } from '../plugins/plugin.module';
import { TasksModule } from '../tasks/tasks.module';
import { CollectModule } from '../collect/collect.module';
import { AdminController } from './admin.controller';
import { AdminConsoleController } from './admin-console.controller';
import { AdminConsoleService } from './admin-console.service';
import { AdminOpsController } from './admin-ops.controller';
import { AdminBoundaryAController } from './admin-boundary-a.controller';
import { AdminBoundaryController } from './admin-boundary.controller';
import { AdminBoundaryService } from './admin-boundary.service';
import { AdminStorageController } from './admin-storage.controller';
import { WorkspaceStorageController } from './workspace-storage.controller';
import { StorageGovernanceService } from './storage-governance.service';
import { AdminGuard } from './admin.guard';
import { AdminService } from './admin.service';
import { AdminPluginsController } from './admin-plugins.controller';
import { AdminPluginsService } from './admin-plugins.service';
import { AdminAssistantP1Controller } from './admin-assistant-p1.controller';
import { AdminAssistantP1Service } from './admin-assistant-p1.service';

/**
 * 管理员 / RBAC + 后台控制台模块。
 * 导入 Billing/Referral/Payment 复用退款、解冻等既有逻辑；
 * 导入 Skill/Plugin/Tasks/Collect 供 AdminOpsController 包装运维面
 * （系统运维/模型/技能/插件/任务中心）。Models/System/Ai 均为 @Global，
 * 直接注入其 service，不反向 import SystemModule，避免与
 * SystemModule→AdminModule 成环。
 * @Global：models/skills/plugins/digital-humans 等模块的写接口直接用
 * AdminGuard 收口，无需逐个 import 本模块（漏一个就会 DI 报错）。
 * 边界项：AdminBoundaryA（音色中心/BYOK 统计）、AdminBoundary
 * （合规规则库/帮助手册）、AdminStorage/WorkspaceStorage（存储治理）。
 */
@Global()
@Module({
  imports: [
    ConfigCenterModule,
    BillingModule,
    ReferralModule,
    PaymentModule,
    SkillModule,
    PluginModule,
    TasksModule,
    CollectModule,
  ],
  controllers: [
    AdminController,
    AdminConsoleController,
    AdminOpsController,
    AdminBoundaryAController,
    AdminBoundaryController,
    AdminStorageController,
    WorkspaceStorageController,
    AdminPluginsController,
    AdminAssistantP1Controller,
  ],
  providers: [AdminService, AdminGuard, AdminConsoleService, AdminBoundaryService, StorageGovernanceService, AdminPluginsService, AdminAssistantP1Service], 
  exports: [AdminService, AdminGuard, AdminConsoleService, StorageGovernanceService],
})
export class AdminModule {}
