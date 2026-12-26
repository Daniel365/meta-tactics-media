import { Body, Controller, Get, HttpException, Param, Post, Req } from '@nestjs/common';
import { CheckoutService } from './checkout.service';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { CashierError } from '@meta/payment-client';

/**
 * 统一收银台四接口（契约 1.2，梦媒适配器）：
 *   POST /api/billing/checkout/quote
 *   POST /api/billing/checkout/confirm
 *   GET  /api/billing/checkout/orders/:biz_order_no
 *   POST /api/billing/checkout/orders/:biz_order_no/close
 * mock-confirm 是模拟支付第二阶段，收敛在适配器内，不是第五个共享接口。
 * 全部要求登录；未登录回契约错误 AUTH_REQUIRED，字段全下划线。
 */
@Controller('billing/checkout')
export class CheckoutController {
  constructor(
    private readonly svc: CheckoutService,
    private readonly auth: AuthService,
  ) {}

  private userId(req: any): string {
    try {
      return this.auth.requireUserId(sessionCandidates(req, 'user'));
    } catch {
      const err = new CashierError('AUTH_REQUIRED', '请先登录');
      throw new HttpException(err.toBody(), err.http);
    }
  }

  @Post('quote')
  quote(@Req() req: any, @Body() body: any) {
    return this.svc.quote(this.userId(req), body ?? {});
  }

  @Post('confirm')
  confirm(@Req() req: any, @Body() body: any) {
    return this.svc.confirm(this.userId(req), body ?? {});
  }

  @Get('orders/:biz_order_no')
  getOrder(@Req() req: any, @Param('biz_order_no') bizOrderNo: string) {
    return this.svc.getOrder(this.userId(req), bizOrderNo);
  }

  @Post('orders/:biz_order_no/close')
  closeOrder(
    @Req() req: any,
    @Param('biz_order_no') bizOrderNo: string,
    @Body() body: any,
  ) {
    return this.svc.closeOrder(this.userId(req), bizOrderNo, body ?? {});
  }

  @Post('orders/:biz_order_no/mock-confirm')
  mockConfirm(
    @Req() req: any,
    @Param('biz_order_no') bizOrderNo: string,
    @Body() body: any,
  ) {
    return this.svc.mockConfirm(this.userId(req), bizOrderNo, body ?? {});
  }
}
