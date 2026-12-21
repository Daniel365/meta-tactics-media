import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { EventEmitter } from 'node:events';

/**
 * 进程内领域事件总线（组件间解耦）。
 *
 * 订单支付成功发 `order.paid`，积分入账/会员开通/邀请计佣各自订阅；
 * 退款发 `order.refunded` 做回滚。订阅方异常只记日志不拖垮发布方
 * （支付回调必须尽快返回渠道），失败补偿靠查单补单与履约重试。
 *
 * 事件名约定：<组件>.<动作>，如 order.paid / order.refunded / config.changed。
 */
@Injectable()
export class DomainEventsService {
  private readonly logger = new Logger(DomainEventsService.name);
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  emit(event: string, payload: Record<string, any>): boolean {
    return this.emitter.emit(event, payload);
  }

  on(event: string, handler: (payload: Record<string, any>) => void | Promise<void>): void {
    this.emitter.on(event, (payload) => {
      // 同步异常向上抛：支付回调靠它决定回 SUCCESS 还是 FAIL 让渠道重试，
      // 吞掉会造成「已回成功但未履约」。异步异常只记日志（靠查单补单补偿）。
      const out = handler(payload);
      if (out && typeof (out as Promise<void>).catch === 'function') {
        (out as Promise<void>).catch((e) =>
          this.logger.error(`handler ${event} failed: ${(e as Error).message}`),
        );
      }
    });
  }
}

@Global()
@Module({
  providers: [DomainEventsService],
  exports: [DomainEventsService],
})
export class DomainEventsModule {}
