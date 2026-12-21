import { Body, Controller, Get, Logger, Post, Req, Res } from '@nestjs/common';
import { DomainEventsService } from '../common/domain-events';
import { PaymentService } from './payment.service';

/**
 * 支付回调入口（全局前缀 api 下：/api/payments/...）。
 *
 * 鉴权：回调由渠道服务器发起，不做登录鉴权，靠适配器验签把关。
 * 现有全局 WorkspaceGuard 只拦截 /api/workspaces/:id，不影响本控制器；
 * 若集成方后续加全局登录守卫，必须把 wechat/notify、alipay/notify 加入白名单。
 *
 * 履约：验签通过后发 'order.paid' 事件 {orderNo, channel, tradeNo, paidFen, paidAt}，
 * Billing 订阅后核对金额并履约。事件处理抛错时本控制器回失败响应，
 * 渠道会重试回调——因此 Billing 履约必须按 orderNo 幂等。
 *
 * rawBody：微信验签覆盖原始请求字节，依赖 main.ts json parser 的 verify 钩子
 * 把 req.rawBody 透传到这里；支付宝为表单参数验签，不依赖 rawBody。
 */
@Controller('payments')
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);

  constructor(
    private readonly payment: PaymentService,
    private readonly events: DomainEventsService,
  ) {}

  /** 当前可用支付渠道（只含已配置完整的 + 开发 mock） */
  @Get('channels')
  channels() {
    return this.payment.availableChannels();
  }

  @Post('wechat/notify')
  async wechatNotify(@Req() req: any, @Body() body: any, @Res() res: any) {
    try {
      const rawBody: Buffer | string =
        req?.rawBody ?? Buffer.from(JSON.stringify(body ?? {}), 'utf8');
      const result = await this.payment.handleNotify('wechat', req?.headers ?? {}, rawBody, body);
      await this.events.emit('order.paid', {
        orderNo: result.orderNo,
        channel: 'wechat',
        tradeNo: result.tradeNo,
        paidFen: result.paidFen,
        paidAt: result.paidAt,
      });
      return res.status(200).json({ code: 'SUCCESS', message: '成功' });
    } catch (e) {
      // 只记错误信息（适配器错误不含密钥），回 FAIL 让微信按其策略重试
      this.logger.warn(`[payment] 微信回调处理失败：${(e as Error).message}`);
      return res.status(500).json({ code: 'FAIL' });
    }
  }

  @Post('alipay/notify')
  async alipayNotify(@Req() req: any, @Body() body: any, @Res() res: any) {
    try {
      const rawBody: Buffer | string = req?.rawBody ?? '';
      const result = await this.payment.handleNotify('alipay', req?.headers ?? {}, rawBody, body);
      await this.events.emit('order.paid', {
        orderNo: result.orderNo,
        channel: 'alipay',
        tradeNo: result.tradeNo,
        paidFen: result.paidFen,
        paidAt: result.paidAt,
      });
      // 支付宝只认纯文本 success（小写），其它任何内容都会触发重试
      return res.status(200).type('text/plain').send('success');
    } catch (e) {
      this.logger.warn(`[payment] 支付宝回调处理失败：${(e as Error).message}`);
      return res.status(200).type('text/plain').send('failure');
    }
  }
}
