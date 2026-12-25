import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { BillingService } from './billing.service';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';

/**
 * 计费接口全部要求登录（开发演示回落开关开启时除外），
 * 订单按归属校验，匿名请求 401，不再回落演示账号串账。
 */
@Controller('billing')
export class BillingController {
  constructor(
    private readonly svc: BillingService,
    private readonly auth: AuthService,
  ) {}

  private userId(req: any): string {
    return this.auth.requireUserId(sessionCandidates(req, 'user'));
  }

  @Get()
  snapshot(@Req() req: any, @Query('workspace_id') ws?: string) {
    return this.svc.snapshot(this.userId(req), ws);
  }

  @Post('quote')
  quote(@Req() req: any, @Body() body: { kind: string; params?: any }) {
    return this.svc.quote(this.userId(req), body);
  }

  @Post('orders')
  createOrder(@Req() req: any, @Body() body: { sku: string; workspace_id?: string; catalog_revision?: number }) {
    return this.svc.createOrder(this.userId(req), body);
  }

  @Get('orders')
  orders(@Req() req: any) {
    return { orders: this.svc.listOrders(this.userId(req)) };
  }

  @Get('orders/:id')
  order(@Req() req: any, @Param('id') id: string) {
    return this.svc.orderStatus(this.userId(req), id);
  }

  @Post('orders/:id/pay')
  pay(@Req() req: any, @Param('id') id: string, @Body() body: { channel?: string } = {}) {
    return this.svc.payOrder(this.userId(req), id, body ?? {});
  }

  @Post('orders/:id/refund')
  refund(@Req() req: any, @Param('id') id: string, @Body() body: { amount_fen?: number; reason?: string } = {}) {
    return this.svc.refundOrder(this.userId(req), id, body ?? {});
  }

  /** 用户侧兑换码兑换（积分 / 会员天数，幂等 + 限频在 service） */
  @Post('coupons/redeem')
  redeemCoupon(@Req() req: any, @Body() body: { code?: string }) {
    return this.svc.redeemCoupon(this.userId(req), body ?? {});
  }

  @Get('ledger')
  ledger(@Req() req: any, @Query('kind') kind?: string, @Query('workspace_id') ws?: string) {
    return this.svc.ledger(this.userId(req), kind, ws);
  }
}
