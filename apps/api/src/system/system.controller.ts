import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { ConfigService } from './config.service';
import { CatalogService } from './catalog.service';
import { ScheduleService } from './schedule.service';
import { GATEWAY_SUPPORTS, VideoIntelService } from '../video-intel/video-intel.service';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { AiService } from '../common/ai.service';
import { StorageService } from '../storage/storage.service';
import { CollectHub } from '../collect/collect-hub.service';
import { CollectLedgerService } from '../collect/collect-ledger.service';

/**
 * 系统管理 · 系统配置。
 *
 * 全局配置（不属于某个工作台），与 /workspaces/:id/settings 分工：
 *   /system/*        → 环境变量、自动采集调度、服务状态
 *   /workspaces/:id  → 工作台自己的规则、模型、平台清单
 */
@Controller('system')
export class SystemController {
  constructor(
    private readonly config: ConfigService,
    private readonly catalogSvc: CatalogService,
    private readonly schedule: ScheduleService,
    private readonly vi: VideoIntelService,
    private readonly ai: AiService,
    private readonly db: StorageService,
    private readonly hub: CollectHub,
    private readonly ledger: CollectLedgerService,
    private readonly gateway: GatewayProxyService,
  ) {}

  /**
   * 采集层全貌：每条通道能干什么、今天花了多少钱、各场景按什么顺序选通道。
   *
   * 通道矩阵改读 gateway /v1/collect/channels（§5.7）；端点未上线/不可达时
   * 用本地兜底 [genesis_gateway, seed_fixture]，不再注入 direct/redfox/tikhub。
   */
  @Get('collect')
  @UseGuards(AdminGuard)
  @RequirePermission('system:read')
  async collect() {
    const local = [
      {
        name: 'genesis_gateway',
        costPerCall: 0,
        supports: GATEWAY_SUPPORTS,
        health: () => ({
          available: this.gateway.configured,
          reason: this.gateway.configured ? undefined : '未配置 GATEWAY_KEY',
          fatal: !this.gateway.configured,
        }),
      },
      {
        name: 'seed_fixture',
        costPerCall: 0,
        supports: [{ platform: 'douyin', scenes: ['hot', 'search', 'accounts', 'url'] }],
        health: () => ({ available: true }),
      },
    ];
    const remote = await this.gateway.channels();
    const channels = remote?.length ? remote : local;
    return {
      channels: this.hub.describe(channels),
      matrix: this.hub.matrix(channels),
      source: remote?.length ? 'gateway' : 'local',
      spend: this.ledger.status(),
      breakdown: this.ledger.breakdown(),
    };
  }

  /** 全量生效配置（分好组），系统配置页与「服务连接」tab 共用 */
  @Get('config')
  @UseGuards(AdminGuard)
  @RequirePermission('system:read')
  effective() { return this.config.effective(); }

  /**
   * 平台 / 比例 / 清晰度 / 模型 / 路由键目录（单一路径字面量，与 config/reveal/:key 不冲突）。
   */
  @Get('config/catalog')
  @UseGuards(AdminGuard)
  @RequirePermission('system:read')
  catalog() { return this.catalogSvc.catalog(); }

  /**
   * 敏感项回显：只回掩码与是否已配置，不再返回明文
   * （此前无鉴权可读明文密钥，现需管理员 system:read 且脱敏）。
   */
  @Get('config/reveal/:key')
  @UseGuards(AdminGuard)
  @RequirePermission('system:read')
  reveal(@Param('key') key: string) {
    const value = this.config.reveal(key);
    const masked = !value ? '' : value.length <= 4 ? '****' : `${'*'.repeat(Math.min(8, value.length - 4))}${value.slice(-4)}`;
    return { key, value: masked, masked: true, configured: !!value };
  }

  @Post('config')
  @UseGuards(AdminGuard)
  @RequirePermission('system:write')
  save(@Body() body: Record<string, string>) { return this.config.setMany(body ?? {}); }

  @Post('config/:key/reset')
  @UseGuards(AdminGuard)
  @RequirePermission('system:write')
  reset(@Param('key') key: string) { return this.config.reset(key); }

  /** 三路通道的实时状态：模型 / 采集 / 存储 */
  @Get('status')
  @UseGuards(AdminGuard)
  @RequirePermission('system:read')
  status(@Query('workspace') workspace?: string) {
    const ws = workspace
      || (this.db.db.prepare("SELECT id FROM workspaces WHERE id NOT LIKE 'demo%' LIMIT 1").get() as any)?.id
      || '';
    const feed = ws ? this.vi.feed(ws) : null;
    return {
      model: {
        configured: this.ai.live,
        model: this.config.get('OPENAI_MODEL'),
        base_url: this.config.get('OPENAI_BASE_URL'),
        local_agent: this.config.get('AI_LOCAL_AGENT'),
      },
      collect: feed?.channel ?? null,
      workspace: ws,
      schedule: this.schedule.status(),
    };
  }

  @Get('schedule')
  @UseGuards(AdminGuard)
  @RequirePermission('system:read')
  scheduleStatus() { return this.schedule.status(); }

  /** 立即执行一次（页面按钮） */
  @Post('schedule/run')
  @UseGuards(AdminGuard)
  @RequirePermission('system:write')
  runNow() { return this.schedule.run('manual'); }
}
