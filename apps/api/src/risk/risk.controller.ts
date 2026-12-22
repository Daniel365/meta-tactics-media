import {
  Body, Controller, Get, Param, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import type { AdminInfo } from '../admin/admin.service';
import { RiskService } from './risk.service';

/**
 * 后台风控告警接口（/api/admin/risk/*）：AdminGuard + 权限点。
 * risk:read 查看；risk:write 同步/限流/IP 禁止/忽略/解除；
 * risk:ban 一键封禁账号（默认仅超管，运营不可封禁）。
 * 写操作均需 body.confirm=true 二次确认（忽略/已处理除外），并记审计。
 */
@Controller('admin/risk')
@UseGuards(AdminGuard)
export class AdminRiskController {
  constructor(private readonly risk: RiskService) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  @RequirePermission('risk:read')
  @Get('alerts')
  listAlerts(@Query() query: any) {
    return this.risk.listAlerts(query ?? {});
  }

  @RequirePermission('risk:read')
  @Get('alerts/:id')
  alertDetail(@Param('id') id: string) {
    return this.risk.alertDetail(id);
  }

  @RequirePermission('risk:read')
  @Get('punishments')
  listPunishments(@Query() query: any) {
    return this.risk.listPunishments(query ?? {});
  }

  /** 接收处罚开关切换（默认开；关时只记告警不处罚） */
  @RequirePermission('risk:write')
  @Post('enforcement')
  enforcement(@Req() req: any, @Body() body: any) {
    return this.risk.setEnforcement(this.admin(req), body ?? {});
  }

  @RequirePermission('risk:write')
  @Post('sync')
  sync(@Req() req: any) {
    return this.risk.syncFromGateway(this.admin(req));
  }

  @RequirePermission('risk:ban')
  @Post('alerts/:id/ban')
  ban(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.risk.banAccount(this.admin(req), id, body ?? {});
  }

  @RequirePermission('risk:write')
  @Post('alerts/:id/ip-blacklist')
  ipBlacklist(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.risk.blacklistIp(this.admin(req), id, body ?? {});
  }

  @RequirePermission('risk:write')
  @Post('alerts/:id/throttle')
  throttle(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.risk.throttle(this.admin(req), id, body ?? {});
  }

  @RequirePermission('risk:write')
  @Post('alerts/:id/ignore')
  ignore(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.risk.ignore(this.admin(req), id, body ?? {});
  }

  @RequirePermission('risk:write')
  @Post('alerts/:id/handled')
  handled(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.risk.markAlertHandled(this.admin(req), id, body ?? {});
  }

  @RequirePermission('risk:write')
  @Post('punishments/:id/lift')
  lift(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.risk.liftPunishment(this.admin(req), id, body ?? {});
  }
}

/**
 * 网关风控 webhook（/api/risk/webhook）：无管理员会话，靠 HMAC 签名把关。
 * secret 未配置拒绝接收，见 RiskService.handleWebhook。
 */
@Controller('risk')
export class RiskWebhookController {
  constructor(private readonly risk: RiskService) {}

  @Post('webhook')
  webhook(@Req() req: any, @Body() body: any) {
    return this.risk.handleWebhook(req?.rawBody, req?.headers ?? {}, body ?? {});
  }
}
