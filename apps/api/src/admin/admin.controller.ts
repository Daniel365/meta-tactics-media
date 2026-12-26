import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AdminService, type AdminInfo } from './admin.service';
import { sessionCandidates } from '../common/session-cookie';
import { AdminGuard, AdminPublic, RequirePermission } from './admin.guard';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import {
  PAYMENT_APP_CODE,
  PAYMENT_JSON_VERSION,
  PaymentChannelConfigService,
  checkoutCatalogForAdmin,
  type ChannelPatch,
} from '../payment/payment-channel-config.service';

/**
 * 管理员后台接口（全局前缀 api 之下，即 /api/admin/*）。
 * 类级 AdminGuard 全覆盖：除登录公开外，每个接口必须显式标注权限，
 * 未标注默认 403（见 admin.guard.ts）。
 *
 * 支付渠道配置维护在专用表 payment_channel_configs（app_code=metadream，
 * 见 PaymentChannelConfigService）；本控制器只做鉴权/审计/入参形状，
 * 渠道读写与 JSON 同步契约都在该服务。通用项仍走配置中心。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly config: DynamicConfigService,
    private readonly paymentChannels: PaymentChannelConfigService,
  ) {}

  /**
   * 初始化状态（未登录可查，但 service 内限本机 loopback + 本机 Host/Origin，
   * 远程返回 403，不泄露是否未初始化）。登录页据此自动引导到 /setup。
   */
  @AdminPublic()
  @Get('setup/status')
  setupStatus(@Req() req: any) {
    return this.adminService.setupStatus(req);
  }

  /**
   * 初始化首个超级管理员：仅未初始化 + 本机开放，完成后锁定（重复 409），
   * 限频与审计在 service 内。成功后不发会话，前端跳登录页用新密码登录。
   */
  @AdminPublic()
  @Post('setup')
  initializeAdmin(
    @Req() req: any,
    @Body() body: { username?: string; email?: string; password?: string; confirm_password?: string; confirmPassword?: string },
  ) {
    return this.adminService.initializeAdmin(req, body ?? {});
  }

  /** 管理员登录：写 httpOnly cookie metadream_admin_sid */
  @AdminPublic()
  @Post('auth/login')
  login(
    @Body() body: { username?: string; email?: string; identifier?: string; password?: string },
    @Res({ passthrough: true }) res: any,
  ) {
    // 登录标识兼容三字段：identifier 优先，其次 username（可填邮箱），再 email
    const identifier = body?.identifier ?? body?.username ?? body?.email ?? '';
    return this.adminService.login(identifier, body?.password ?? '', res);
  }

  @RequirePermission()
  @Post('auth/logout')
  logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.adminService.logout(sessionCandidates(req, 'admin'), res);
  }

  /** 当前管理员 + 权限点 + 可见菜单（初始密码未改时也可访问，供前端引导改密） */
  @RequirePermission()
  @Get('auth/me')
  me(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.adminService.me(sessionCandidates(req, 'admin'), res);
  }

  @RequirePermission()
  @Post('auth/password')
  changePassword(
    @Req() req: any,
    @Body() body: { old_password?: string; new_password?: string; oldPassword?: string; newPassword?: string },
  ) {
    return this.adminService.changePassword(
      sessionCandidates(req, 'admin'),
      body?.old_password ?? body?.oldPassword ?? '',
      body?.new_password ?? body?.newPassword ?? '',
    );
  }

  /* --------------------------- 动态配置中心 --------------------------- */

  /** 全量配置（分组、敏感脱敏、configured / 来源标记） */
  @RequirePermission('config:read')
  @Get('configs')
  listConfigs() {
    return this.config.listForAdmin();
  }

  /**
   * 写一项配置，body {value, reason}；key 含点分命名空间，路由 param 原样传入。
   * 渠道键 payment.wechat.* / payment.alipay.* 已迁专用表：旧入口保存改写表，
   * 避免配置中心页与支付页双写分叉（旧键仅作双读回落，不再写入）。
   */
  @RequirePermission('config:write')
  @Put('configs/:key')
  setConfig(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { value?: unknown; reason?: string },
  ) {
    if (!body || !('value' in body)) throw new BadRequestException('缺少 value');
    const admin = req.admin as AdminInfo;
    const result = /^payment\.(wechat|alipay)\./.test(key)
      ? this.paymentChannels.setByConfigKey(key, body.value, admin.username)
      : this.config.set(key, body.value, admin.username, body.reason ?? '');
    // result.value 对敏感项已是掩码，可安全进审计；旧键入参已归一 canonical 落库
    this.adminService.audit(admin.id, 'config:update', result.key ?? key, {
      reason: body.reason ?? '',
      value: result.value,
      version: result.version,
    });
    return { ok: true, ...result };
  }

  @RequirePermission('config:read')
  @Get('configs/:key/versions')
  configVersions(@Param('key') key: string) {
    return this.config.versions(key);
  }

  /** 回滚到指定版本，body {version}；敏感项不可回滚（版本表只存掩码） */
  @RequirePermission('config:write')
  @Post('configs/:key/rollback')
  rollbackConfig(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { version?: number; reason?: string },
  ) {
    const admin = req.admin as AdminInfo;
    const result = this.config.rollback(key, Number(body?.version), admin.username);
    this.adminService.audit(admin.id, 'config:rollback', key, {
      to_version: Number(body?.version),
      reason: body?.reason ?? '',
      version: result.version,
    });
    return { ok: true, ...result };
  }

  /* ------- 支付渠道专用表（通用渠道维护，channel_type 自由填写） ------- */

  /** 渠道列表：元信息 + 商户参数脱敏 + 结算方式目录（选项/模板/必填） */
  @RequirePermission('config:read')
  @Get('payment/channels')
  listPaymentChannels() {
    return {
      ok: true,
      app_code: PAYMENT_APP_CODE,
      channels: this.paymentChannels.listForAdmin(),
      general: this.paymentChannels.generalSettings(),
      checkout_catalog: checkoutCatalogForAdmin(),
    };
  }

  private channelPatch(body: any): ChannelPatch {
    // 契约键一律 snake_case；旧 camelCase 入参仅入站兼容，响应只出 snake_case
    return {
      values: body?.values,
      config: body?.config,
      status: body?.status,
      sort_order: body?.sort_order ?? body?.sortOrder,
      name: body?.name,
      description: body?.description,
      checkout_kind: body?.checkout_kind ?? body?.checkoutKind,
      extra: body?.extra,
    };
  }

  private requireReason(body: any): string {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('修改原因必填（将记入审计）');
    return reason;
  }

  /** 新增渠道，body {channel_type, name, description, checkout_kind, status, sort_order, config, extra, reason} */
  @RequirePermission('config:write')
  @Post('payment/channels')
  createPaymentChannel(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    const admin = req.admin as AdminInfo;
    const result = this.paymentChannels.createChannel(
      { ...this.channelPatch(body), channel_type: body?.channel_type ?? body?.channelType },
      admin.username,
    );
    this.adminService.audit(admin.id, 'payment:channel-create', result.channel_type, {
      reason, changed: result.changed, status: result.status, sort_order: result.sort_order,
    });
    return { ok: true, ...result };
  }

  /** 保存渠道（config 全量替换或 values 合并），审计只记变更字段名 */
  @RequirePermission('config:write')
  @Put('payment/channels/:channel')
  updatePaymentChannel(
    @Req() req: any,
    @Param('channel') channel: string,
    @Body() body: any,
  ) {
    const reason = this.requireReason(body);
    const admin = req.admin as AdminInfo;
    const result = this.paymentChannels.updateChannel(
      channel, this.channelPatch(body), admin.username,
    );
    this.adminService.audit(admin.id, 'payment:channel-update', channel, {
      reason, changed: result.changed, status: result.status, sort_order: result.sort_order,
    });
    return { ok: true, ...result };
  }

  /** 删除渠道，body {reason} */
  @RequirePermission('config:write')
  @Post('payment/channels/:channel/delete')
  deletePaymentChannel(
    @Req() req: any,
    @Param('channel') channel: string,
    @Body() body: any,
  ) {
    const reason = this.requireReason(body);
    const admin = req.admin as AdminInfo;
    const result = this.paymentChannels.deleteChannel(channel);
    this.adminService.audit(admin.id, 'payment:channel-delete', channel, { reason });
    return { ok: true, ...result };
  }

  /* ------- 支付配置 JSON 导入 / 导出（通用 channels map，兼容旧结构） ------- */

  /** 导出：{version,app_code,channels:{<任意channel_type>:{…}},general}，密钥掩码 */
  @RequirePermission('config:read')
  @Get('payment/config-json')
  exportPaymentConfigJson(@Req() req: any) {
    const admin = req.admin as AdminInfo;
    const data = this.paymentChannels.exportJson();
    this.adminService.audit(admin.id, 'payment:config-json-export', 'payment', {
      app_code: PAYMENT_APP_CODE,
      version: PAYMENT_JSON_VERSION,
    });
    return { ok: true, data };
  }

  /** 导入预览 diff：白名单/app_code 防串在服务层校验，密钥只显示将更新/保留 */
  @RequirePermission('config:write')
  @Post('payment/config-json/preview')
  previewPaymentConfigJson(@Body() body: { data?: unknown }) {
    const entries = this.paymentChannels.parseImport(body?.data);
    return {
      ok: true,
      summary: this.paymentChannels.importSummary(entries),
      entries: entries.map(({ value: _value, channel: _channel, field: _field, ...rest }) => rest),
    };
  }

  /** 确认导入：渠道项写专用表、general 写配置中心，审计只记键与动作 */
  @RequirePermission('config:write')
  @Post('payment/config-json/import')
  importPaymentConfigJson(@Req() req: any, @Body() body: { data?: unknown; reason?: string }) {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('导入原因必填（将记入审计）');
    const admin = req.admin as AdminInfo;
    const entries = this.paymentChannels.parseImport(body?.data);
    const applied = this.paymentChannels.applyImport(entries, admin.username, reason);
    const summary = this.paymentChannels.importSummary(entries);
    this.adminService.audit(admin.id, 'payment:config-json-import', 'payment', {
      reason,
      applied,
      kept_secrets: entries.filter((e) => e.action === 'keep').map((e) => e.key),
      unchanged: entries.filter((e) => e.action === 'unchanged').map((e) => e.key),
      summary,
    });
    return { ok: true, applied, summary };
  }
}
