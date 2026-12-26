import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard, RequirePermission } from './admin.guard';
import type { AdminInfo } from './admin.service';
import { AdminConsoleService } from './admin-console.service';

/**
 * 后台管理控制台接口（/api/admin/*，与 AdminController 同前缀分工：
 * 那边是登录/改密/配置中心，这边是业务运营面）。
 * 类级 AdminGuard + 每接口显式权限点，未标注默认 403；写操作在
 * AdminConsoleService 内统一记审计。分页统一 {items,total,page,page_size}。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminConsoleController {
  constructor(private readonly console_: AdminConsoleService) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  /* ------------------------------ 概览 ------------------------------ */

  /** 概览看板：?range=today|7d|30d（默认 7d），含环比/趋势/分布/待办/最近动态 */
  @RequirePermission('dashboard:read')
  @Get('dashboard')
  dashboard(@Query() query: any) {
    return this.console_.dashboard(query ?? {});
  }

  /* ------------------------------ 用户 ------------------------------ */

  @RequirePermission('users:read')
  @Get('users')
  listUsers(@Query() query: any) {
    return this.console_.listUsers(query);
  }

  @RequirePermission('users:read')
  @Get('users/:id')
  userDetail(@Param('id') id: string) {
    return this.console_.userDetail(id);
  }

  @RequirePermission('users:adjust')
  @Post('users/:id/status')
  setUserStatus(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.setUserStatus(this.admin(req), id, body ?? {});
  }

  @RequirePermission('users:adjust')
  @Post('users/:id/credits')
  adjustUserCredits(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.adjustUserCredits(this.admin(req), id, body ?? {});
  }

  @RequirePermission('users:adjust')
  @Post('users/:id/membership')
  grantMembership(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.grantMembership(this.admin(req), id, body ?? {});
  }

  @RequirePermission('users:write')
  @Post('users')
  createUser(@Req() req: any, @Body() body: any) {
    return this.console_.createUser(this.admin(req), body ?? {});
  }

  @RequirePermission('users:write')
  @Put('users/:id')
  updateUser(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.updateUser(this.admin(req), id, body ?? {});
  }

  @RequirePermission('users:write')
  @Post('users/:id/reset-password')
  resetUserPassword(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.resetUserPassword(this.admin(req), id, body ?? {});
  }

  @RequirePermission('users:write')
  @Delete('users/:id')
  deleteUser(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.deleteUser(this.admin(req), id, body ?? {});
  }

  @RequirePermission('users:write')
  @Post('users/:id/delete')
  deleteUserPost(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.deleteUser(this.admin(req), id, body ?? {});
  }

  /* ------------------------------ 系统用户 ------------------------------ */

  @RequirePermission('system-users:read')
  @Get('system-users')
  listSystemUsers(@Query() query: any) {
    return this.console_.listSystemUsers(query ?? {});
  }

  @RequirePermission('system-users:write')
  @Post('system-users')
  createSystemUser(@Req() req: any, @Body() body: any) {
    return this.console_.createSystemUser(this.admin(req), body ?? {});
  }

  @RequirePermission('system-users:write')
  @Put('system-users/:id')
  updateSystemUser(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.updateSystemUser(this.admin(req), id, body ?? {});
  }

  @RequirePermission('system-users:write')
  @Post('system-users/:id/reset-password')
  resetSystemUserPassword(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.resetSystemUserPassword(this.admin(req), id, body ?? {});
  }

  @RequirePermission('system-users:write')
  @Post('system-users/:id/status')
  setSystemUserStatus(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.setSystemUserStatus(this.admin(req), id, body ?? {});
  }

  @RequirePermission('system-users:write')
  @Delete('system-users/:id')
  deleteSystemUser(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.deleteSystemUser(this.admin(req), id, body ?? {});
  }

  @RequirePermission('system-users:write')
  @Post('system-users/:id/delete')
  deleteSystemUserPost(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.deleteSystemUser(this.admin(req), id, body ?? {});
  }

  /* ------------------------------ 商品 / 权益 ------------------------------ */

  @RequirePermission('products:read')
  @Get('products')
  listProducts() {
    return this.console_.listProducts();
  }

  @RequirePermission('products:write')
  @Post('products')
  createProduct(@Req() req: any, @Body() body: any) {
    return this.console_.createProduct(this.admin(req), body ?? {});
  }

  @RequirePermission('products:write')
  @Put('products/:sku')
  updateProduct(@Req() req: any, @Param('sku') sku: string, @Body() body: any) {
    return this.console_.updateProduct(this.admin(req), sku, body ?? {});
  }

  @RequirePermission('products:write')
  @Post('products/:sku/toggle')
  toggleProduct(@Req() req: any, @Param('sku') sku: string, @Body() body: any) {
    return this.console_.toggleProduct(this.admin(req), sku, body ?? {});
  }

  @RequirePermission('benefits:write')
  @Put('products/:sku/benefits')
  setProductBenefits(@Req() req: any, @Param('sku') sku: string, @Body() body: any) {
    return this.console_.setProductBenefits(this.admin(req), sku, body ?? {});
  }

  @RequirePermission('benefits:read')
  @Get('benefits')
  listBenefits() {
    return this.console_.listBenefits();
  }

  @RequirePermission('benefits:write')
  @Post('benefits')
  createBenefit(@Req() req: any, @Body() body: any) {
    return this.console_.createBenefit(this.admin(req), body ?? {});
  }

  @RequirePermission('benefits:write')
  @Put('benefits/:id')
  updateBenefit(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.updateBenefit(this.admin(req), id, body ?? {});
  }

  @RequirePermission('benefits:publish')
  @Post('benefits/:id/publish')
  publishBenefit(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.publishBenefit(this.admin(req), id, body ?? {});
  }

  @RequirePermission('benefits:read')
  @Get('benefits/:id/versions')
  benefitVersions(@Param('id') id: string) {
    return this.console_.benefitVersions(id);
  }

  @RequirePermission('benefits:publish')
  @Post('benefits/:id/rollback')
  rollbackBenefit(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.rollbackBenefit(this.admin(req), id, body ?? {});
  }

  /* ------------------------------ 扣分表 ------------------------------ */

  @RequirePermission('prices:read')
  @Get('feature-prices')
  listFeaturePrices() {
    return this.console_.listFeaturePrices();
  }

  @RequirePermission('prices:write')
  @Put('feature-prices/:key')
  updateFeaturePrice(@Req() req: any, @Param('key') key: string, @Body() body: any) {
    return this.console_.updateFeaturePrice(this.admin(req), key, body ?? {});
  }

  /* ------------------------------ 订单 / 流水 ------------------------------ */

  @RequirePermission('orders:read')
  @Get('orders')
  listOrders(@Query() query: any) {
    return this.console_.listOrders(query);
  }

  @RequirePermission('orders:read')
  @Get('orders/:id')
  orderDetail(@Param('id') id: string) {
    return this.console_.orderDetail(id);
  }

  @RequirePermission('orders:refund')
  @Post('orders/:id/refund')
  refundOrder(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.refundOrder(this.admin(req), id, body ?? {});
  }

  @RequirePermission('orders:refund')
  @Post('orders/:id/refund-reject')
  rejectRefundOrder(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.rejectRefundOrder(this.admin(req), id, body ?? {});
  }

  @RequirePermission('orders:write')
  @Post('orders/:id/close')
  closeOrder(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.closeOrder(this.admin(req), id, body ?? {});
  }

  @RequirePermission('ledger:read')
  @Get('ledger')
  listLedger(@Query() query: any) {
    return this.console_.listLedger(query);
  }

  /* ------------------------------ 邀请分佣 / 结算 ------------------------------ */

  @RequirePermission('referral:read')
  @Get('referral/overview')
  referralOverview() {
    return this.console_.referralOverview();
  }

  @RequirePermission('referral:read')
  @Get('referral/commissions')
  listCommissions(@Query() query: any) {
    return this.console_.listCommissions(query);
  }

  @RequirePermission('referral:read')
  @Get('referral/settlements')
  listSettlements(@Query() query: any) {
    return this.console_.listSettlements(query);
  }

  @RequirePermission('referral:settle')
  @Post('referral/settlements')
  createSettlement(@Req() req: any, @Body() body: any) {
    return this.console_.createSettlement(this.admin(req), body ?? {});
  }

  @RequirePermission('referral:settle')
  @Post('referral/settlements/:id/approve')
  approveSettlement(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.approveSettlement(this.admin(req), id, body ?? {});
  }

  @RequirePermission('referral:settle')
  @Post('referral/settlements/:id/payout')
  payoutSettlement(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.payoutSettlement(this.admin(req), id, body ?? {});
  }

  /* ------------------------------ 兑换码 ------------------------------ */

  @RequirePermission('coupons:read')
  @Get('coupons/batches')
  listCouponBatches(@Query() query: any) {
    return this.console_.listCouponBatches(query);
  }

  @RequirePermission('coupons:write')
  @Post('coupons/batches')
  createCouponBatch(@Req() req: any, @Body() body: any) {
    return this.console_.createCouponBatch(this.admin(req), body ?? {});
  }

  @RequirePermission('coupons:write')
  @Post('coupons/batches/:id/disable')
  disableCouponBatch(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.disableCouponBatch(this.admin(req), id, body ?? {});
  }

  @RequirePermission('coupons:read')
  @Get('coupons')
  listCoupons(@Query() query: any) {
    return this.console_.listCoupons(query);
  }

  /* ------------------------------ 公告 ------------------------------ */

  @RequirePermission('announcements:read')
  @Get('announcements')
  listAnnouncements(@Query() query: any) {
    return this.console_.listAnnouncements(query);
  }

  @RequirePermission('announcements:write')
  @Post('announcements')
  createAnnouncement(@Req() req: any, @Body() body: any) {
    return this.console_.createAnnouncement(this.admin(req), body ?? {});
  }

  @RequirePermission('announcements:write')
  @Put('announcements/:id')
  updateAnnouncement(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.updateAnnouncement(this.admin(req), id, body ?? {});
  }

  @RequirePermission('announcements:write')
  @Delete('announcements/:id')
  deleteAnnouncement(@Req() req: any, @Param('id') id: string) {
    return this.console_.deleteAnnouncement(this.admin(req), id);
  }

  /* ------------------------------ 审计 ------------------------------ */

  @RequirePermission('audit:read')
  @Get('audit-logs')
  listAuditLogs(@Query() query: any) {
    return this.console_.listAuditLogs(query);
  }

  /* --------------------- meta-tactics-gateway 网关资产 --------------------- */

  @RequirePermission('gateway:read')
  @Get('gateway-assets')
  listGatewayAssets(@Query() query: any) {
    return this.console_.listGatewayAssets(query);
  }

  @RequirePermission('gateway:write')
  @Post('gateway-assets/sync')
  syncGatewayAssets(@Req() req: any) {
    return this.console_.syncGatewayAssets(this.admin(req));
  }

  /** 成本对照：收入（订单 paid 净额）vs 网关 internal 成本，按日毛利/占比 */
  @RequirePermission('dashboard:read')
  @Get('cost-comparison')
  costComparison(@Query() query: any) {
    return this.console_.costComparison(query ?? {});
  }

  @RequirePermission('gateway:read')
  @Get('gateway-assets/mappings')
  listGatewayMappings() {
    return this.console_.listGatewayMappings();
  }

  @RequirePermission('gateway:write')
  @Put('gateway-assets/mappings/:scene')
  updateGatewayMapping(
    @Req() req: any,
    @Param('scene') scene: string,
    @Body() body: any,
  ) {
    return this.console_.updateGatewayMapping(this.admin(req), scene, body ?? {});
  }

  /* ------------------------------ 用户资产 ------------------------------ */

  @RequirePermission('assets:read')
  @Get('user-assets')
  listUserAssets(@Query() query: any) {
    return this.console_.listUserAssets(query);
  }

  @RequirePermission('assets:review')
  @Post('user-assets/:id/review')
  reviewUserAsset(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.console_.reviewUserAsset(this.admin(req), id, body ?? {});
  }

  /* ------------------------------ 支付自检 ------------------------------ */

  @RequirePermission('config:read')
  @Post('payment/self-check')
  paymentSelfCheck(@Req() req: any, @Body() body: any) {
    return this.console_.paymentSelfCheck(this.admin(req), body ?? {});
  }
}
