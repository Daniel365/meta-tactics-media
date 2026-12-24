import { Global, Module } from '@nestjs/common';
import { RealtimeService } from './realtime.service';
import { AdminRealtimeController, NotificationsController, TicketController } from './realtime.controller';

/**
 * 实时层全局模块：业务模块经 DomainEvents 发事件、或直接注入 RealtimeService
 * 注册调度任务/发通知；socket 本体在 main.ts 挂到 HTTP server 上。
 */
@Global()
@Module({
  controllers: [NotificationsController, TicketController, AdminRealtimeController],
  providers: [RealtimeService],
  exports: [RealtimeService],
})
export class RealtimeModule {}
