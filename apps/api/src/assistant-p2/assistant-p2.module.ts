import { Module } from '@nestjs/common';
import { AssistantModule } from '../assistant/assistant.module';
import { BillingModule } from '../billing/billing.module';
import { AssistantP2Controller, AdminAssistantP2Controller } from './assistant-p2.controller';
import { AssistantP2Service } from './assistant-p2.service';

/**
 * AI 助手 P2 模块：生态与规模化（插件工具/批量/定时选题/媒体理解/trace）。
 * 复用 P0 内核的身份与 run 创建，不复制状态机；与 P0/P1 文件隔离。
 */
@Module({
  imports: [AssistantModule, BillingModule],
  controllers: [AssistantP2Controller, AdminAssistantP2Controller],
  providers: [AssistantP2Service],
  exports: [AssistantP2Service],
})
export class AssistantP2Module {}
