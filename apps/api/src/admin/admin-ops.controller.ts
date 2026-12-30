import {
  BadRequestException,
  GoneException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { AdminGuard, RequirePermission } from './admin.guard';
import { AdminService, type AdminInfo } from './admin.service';
import { ConfigService } from '../system/config.service';
import { ScheduleService } from '../system/schedule.service';
import { CatalogService } from '../system/catalog.service';
import { CollectHub } from '../collect/collect-hub.service';
import { CollectLedgerService } from '../collect/collect-ledger.service';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { GATEWAY_SUPPORTS } from '../video-intel/video-intel.service';
import { AiService } from '../common/ai.service';
import { ModelsService } from '../models/models.service';
import { PluginService } from '../plugins/plugin.service';
import { NotFoundException } from '@nestjs/common';
import { SkillService } from '../skills/skill.service';
import { SkillImportService } from '../skills/skill-import.service';
import { JobsService } from '../tasks/jobs.service';
import { runtimeConfigString } from '../config-center/runtime-config';

/**
 * 后台运维面（/api/admin/*）：前台非用户功能迁入后台的统一入口。
 * 包装既有 service（system/models/skills/tasks；插件归用户端生态，管理端不管），不复制业务逻辑；
 * 类级 AdminGuard + 每接口显式权限点，写操作统一审计（reason 适用处必填）。
 * 敏感配置只回掩码、只写不读明文：保存时掩码占位值会被过滤，绝不覆盖真值。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminOpsController {
  constructor(
    private readonly adminSvc: AdminService,
    private readonly config: ConfigService,
    private readonly schedule: ScheduleService,
    private readonly catalogSvc: CatalogService,
    private readonly hub: CollectHub,
    private readonly ledger: CollectLedgerService,
    private readonly gateway: GatewayProxyService,
    private readonly ai: AiService,
    private readonly models: ModelsService,
    private readonly plugins: PluginService,
    private readonly skills: SkillService,
    private readonly skillImports: SkillImportService,
    private readonly jobs: JobsService,
  ) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  private audit(req: any, action: string, target: string, detail: unknown = '') {
    this.adminSvc.audit(this.admin(req).id, action, target, detail);
  }

  /** 高风险写操作必填原因（与配置中心/退款等既有约定一致） */
  private requireReason(body: any): string {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写操作原因（将记入审计日志）');
    return reason;
  }

  /* ================= 系统运维 ================= */

  @RequirePermission('system:read')
  @Get('system-ops')
  async systemOps() {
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
      config: this.config.effective(),
      catalog: this.catalogSvc.catalog(),
      schedule: this.schedule.status(),
      status: {
        model: {
          configured: this.ai.live,
          model: this.config.get('OPENAI_MODEL'),
          base_url: this.config.get('OPENAI_BASE_URL'),
          local_agent: runtimeConfigString('model.local_agent'),
        },
        gateway_configured: this.gateway.configured,
      },
      collect: {
        channels: this.hub.describe(channels),
        matrix: this.hub.matrix(channels),
        source: remote?.length ? 'gateway' : 'local',
        spend: this.ledger.status(),
        breakdown: this.ledger.breakdown(),
      },
    };
  }

  /** 运行时 env 配置（旧注册表分组）：配置中心页统一维护，敏感脱敏、来源明示 */
  @RequirePermission('system:read')
  @Get('env-configs')
  envConfigs() {
    return this.config.effective();
  }

  @RequirePermission('system:write')
  @Post('system-ops/config')
  saveSystemConfig(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    const patch: Record<string, string> = { ...(body?.patch ?? {}) };
    // 掩码占位（****1234）不是真值：敏感项若回传掩码直接跳过，防覆盖密钥
    const secretKeys = new Set(
      this.config.effective().groups.flatMap((g: any) => g.items.filter((i: any) => i.secret).map((i: any) => i.key)),
    );
    const skipped: string[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (secretKeys.has(k) && /^\*{4,}/.test(String(v ?? ''))) {
        delete patch[k];
        skipped.push(k);
      }
    }
    const result = this.config.setMany(patch);
    this.audit(req, 'system:config_save', Object.keys(patch).join(','), { reason, skipped_masked: skipped });
    return { ...result, skipped_masked: skipped };
  }

  @RequirePermission('system:write')
  @Post('system-ops/config/:key/reset')
  resetSystemConfig(@Req() req: any, @Param('key') key: string, @Body() body: any) {
    const reason = this.requireReason(body);
    const result = this.config.reset(key);
    this.audit(req, 'system:config_reset', key, { reason });
    return result;
  }

  @RequirePermission('system:write')
  @Post('system-ops/schedule/run')
  runSchedule(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    this.audit(req, 'system:schedule_run', 'schedule', { reason });
    return this.schedule.run('manual');
  }

  /* ================= 模型中心 ================= */

  @RequirePermission('models:read')
  @Get('model-center')
  async modelCenter() {
    // 后台只看平台行 + 聚合；用户桥接/BYOK 行级明细不出后台
    return {
      models: this.models.platformList(),
      groups: [],
      routes: this.models.sceneRoutes(''),
      aggregate: this.models.aggregateStats(),
      byok: this.models.byokStats(),
    };
  }

  /* ================= 我的插件 / 我的模型（管理员独立插件中心） =================
   * 管理员拥有自己的一套插件/引擎/模型/BYOK：owner_type='admin'、owner=管理员本人，
   * 与用户端 3100 互不可见、互不可操作，不再绑定 test 等普通用户账号。
   * 业务逻辑复用 PluginService/ModelsService 核心服务，只换 owner 作用域；
   * 写操作审计同时记 actor 管理员与 owner。权限点 my-plugins:read/write 独立于平台模型维护。 */

  private auditPlugin(req: any, action: string, target: string, detail: unknown = {}) {
    const admin = this.admin(req);
    this.audit(req, action, target, {
      ...(detail as object),
      owner_type: 'admin',
      owner_id: admin.id,
    });
  }

  /**
   * 我的插件可见性守卫：知识连接器只进用户端（PluginService.visible 对 admin
   * 已排除），运维插件（surface=admin）在 /plugins，两者都不许经本中心操作，
   * 避免管理员资产与用户插件/运维插件串线。
   */
  private async myPluginOr404(req: any, id: string) {
    const plugin: any = await this.plugins.detail(id, this.admin(req).id, 'admin');
    if (!plugin || plugin.surface === 'admin') throw new NotFoundException(`插件不存在：${id}`);
    return plugin;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center')
  async pluginCenter(@Req() req: any) {
    const admin = this.admin(req);
    const canWrite = this.adminSvc.hasPermission(admin.id, 'my-plugins:write');
    return {
      owner: { owner_type: 'admin', owner_id: admin.id, username: admin.username },
      aggregate: this.models.aggregateStats(),
      byok: this.models.byokStats(),
      linked_user: null,
      can_write: canWrite,
      candidates: [],
      // 只列管理员自己的插件形态：知识连接器只进用户端（service 对 admin 已排除，
      // 既有过滤口径保持），surface=admin 的运维插件在 /plugins，不混进我的插件
      plugins: (await this.plugins.list(admin.id, 'admin')).filter((p: any) => p.surface !== 'admin'),
      engines: (await this.plugins.engines('local-agent-bridge', false, admin.id, 'admin')) ?? [],
    };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/bind')
  bindPluginCenterUser() {
    throw new GoneException('管理员独立插件中心已上线：不再绑定用户端账号，插件与模型直接挂管理员本人');
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/toggle')
  async toggleMyPlugin(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const admin = this.admin(req);
    await this.myPluginOr404(req, id);
    const plugin = await this.plugins.toggle(id, !!body?.enabled, admin.id, 'admin');
    if (!plugin) throw new NotFoundException(`插件不存在：${id}`);
    this.auditPlugin(req, 'plugin_center:plugin_toggle', id, { enabled: !!body?.enabled });
    return { plugin };
  }

  // 探测只读：只读角色也能真实检测本人插件状态，不改配置
  @RequirePermission('my-plugins:read')
  @Post('plugin-center/plugins/:id/probe')
  async probeMyPlugin(@Req() req: any, @Param('id') id: string) {
    await this.myPluginOr404(req, id);
    return { probe: await this.plugins.probe(id, this.admin(req).id, 'admin') };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/config')
  async saveMyPluginConfig(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    await this.myPluginOr404(req, id);
    const plugin = await this.plugins.saveConfig(id, body?.config ?? {}, this.admin(req).id, 'admin');
    if (!plugin) throw new NotFoundException(`插件不存在：${id}`);
    this.auditPlugin(req, 'plugin_center:plugin_config', id, { keys: Object.keys(body?.config ?? {}) });
    return { plugin };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/settings')
  async saveMyPluginSettings(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    await this.myPluginOr404(req, id);
    const values = (body?.settings ?? body ?? {}) as Record<string, any>;
    delete (values as any).settings;
    const result = await this.plugins.saveSettings(id, values, this.admin(req).id, 'admin');
    this.auditPlugin(req, 'plugin_center:plugin_settings', id, {
      keys: Object.keys(values),
      errors: result.errors?.length ?? 0,
    });
    return result;
  }

  /**
   * 授权即时生效（规范 §4.4）：拨开关即落库，与配置表单保存生效区分；
   * 只收 manifest 声明过的权限 key（service 内过滤），审计只记 key 不记值正文。
   */
  @RequirePermission('my-plugins:write')
  @Put('plugin-center/plugins/:id/permissions')
  async setMyPluginPermissions(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    await this.myPluginOr404(req, id);
    const permissions = (body?.permissions ?? body ?? {}) as Record<string, any>;
    const plugin = await this.plugins.setPermissions(id, permissions, this.admin(req).id, 'admin');
    if (!plugin) throw new NotFoundException(`插件不存在：${id}`);
    this.auditPlugin(req, 'plugin_center:plugin_permissions', id, { keys: Object.keys(permissions) });
    return { plugin };
  }

  /** 详情记录层：只回管理员本人记录（owner 过滤），不混用户端事件。 */
  @RequirePermission('my-plugins:read')
  @Get('plugin-center/plugins/:id/events')
  async myPluginEvents(@Req() req: any, @Param('id') id: string) {
    await this.myPluginOr404(req, id);
    return { events: this.plugins.events(id, this.admin(req).id, 'admin') };
  }

  /* ---- P1 自制 L1 / 分享 / 审计 / 会员（管理员独立中心同构，owner=管理员本人） ---- */

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/system-capabilities')
  mySystemCapabilities() {
    return { capabilities: this.plugins.systemCapabilities() };
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/templates')
  myTemplates() {
    return { templates: this.plugins.templates() };
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/audit-logs')
  myAuditLogs(@Req() req: any, @Query('view') view?: string, @Query('plugin_id') pluginId?: string, @Query('limit') limit?: string) {
    return { logs: this.plugins.auditLogs(this.admin(req).id, 'admin', view === 'author' ? 'author' : 'user', pluginId ?? '', Number(limit ?? 100)) };
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/distribution-marks')
  myDistributionMarks(@Req() req: any, @Query('mark') mark?: string) {
    return { marks: this.plugins.distributionMarks(this.admin(req).id, 'admin', mark ?? '') };
  }

  @RequirePermission('my-plugins:read')
  @Post('plugin-center/validate')
  validateMyCustom(@Req() req: any, @Body() body: any) {
    return this.plugins.validateCustomManifest(body, this.admin(req).id, 'admin');
  }

  @RequirePermission('my-plugins:read')
  @Post('plugin-center/preview')
  previewMyCustom(@Req() req: any, @Body() body: any) {
    return this.plugins.previewCustomManifest(body, this.admin(req).id, 'admin');
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/import')
  async importMyCustom(@Req() req: any, @Body() body: any) {
    const result = await this.plugins.importCustomManifest(body, this.admin(req).id, 'admin');
    if (!result.ok) throw new BadRequestException(result.errors.join('；'));
    this.auditPlugin(req, 'plugin_center:custom_import', result.plugin?.id ?? '', {});
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/shares/:code')
  previewMyShare(@Req() req: any, @Param('code') code: string) {
    const result = this.plugins.previewShare(code, this.admin(req).id, 'admin');
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/shares/import')
  async importMyShare(@Req() req: any, @Body() body: any) {
    const result = await this.plugins.importShare(body, this.admin(req).id, 'admin');
    if (!result.ok) throw new BadRequestException(result.message);
    this.auditPlugin(req, 'plugin_center:share_import', result.plugin?.id ?? '', {});
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Delete('plugin-center/custom/:id')
  async deleteMyCustom(@Req() req: any, @Param('id') id: string) {
    const result = await this.plugins.deleteCustomManifest(id, this.admin(req).id, 'admin');
    if (!result.ok) throw new NotFoundException(result.message);
    this.auditPlugin(req, 'plugin_center:custom_delete', id, {});
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/plugins/:id')
  async myPluginDetail(@Req() req: any, @Param('id') id: string) {
    const plugin = await this.myPluginOr404(req, id);
    return { plugin };
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/plugins/:id/member-gate')
  async myMemberGate(@Req() req: any, @Param('id') id: string) {
    const plugin: any = await this.myPluginOr404(req, id);
    return { member_gate: plugin.member_gate, price_types: plugin.price_types, pricing: plugin.pricing };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/share')
  createMyShare(@Req() req: any, @Param('id') id: string) {
    const result = this.plugins.createShare(id, this.admin(req).id, 'admin');
    if (!result.ok) throw new BadRequestException(result.message);
    this.auditPlugin(req, 'plugin_center:share_create', id, {});
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/invoke')
  async invokeMyPlugin(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const result = await this.plugins.invoke(id, String(body?.capability ?? ''), body?.params ?? {}, this.admin(req).id, 'admin');
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /* ---- P2 插件市场：管理员独立中心同构（owner=管理员）+ 平台市场运营 ---- */

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/market/config')
  myMarketConfig() {
    return { market_config: this.plugins.marketConfig() };
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/market/list')
  myMarketList(@Req() req: any, @Query('q') q?: string, @Query('category') category?: string,
    @Query('price_type') priceType?: string, @Query('sort') sort?: string) {
    return this.plugins.marketList('admin', this.admin(req).id, { q, category, price_type: priceType, sort });
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/market/submit')
  async myMarketSubmit(@Req() req: any, @Body() body: any) {
    const result = await this.plugins.submitToMarket('admin', this.admin(req).id, String(body?.plugin_id ?? ''), body ?? {});
    if (!result.ok) throw new BadRequestException(result.message);
    this.auditPlugin(req, 'plugin_center:market_submit', body?.plugin_id ?? body?.manifest?.id ?? '', {});
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/market/my/submissions')
  myMarketSubmissions(@Req() req: any) {
    return { submissions: this.plugins.myMarketSubmissions('admin', this.admin(req).id) };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/market/:pluginId/install')
  async myMarketInstall(@Req() req: any, @Param('pluginId') pluginId: string, @Body() body: any) {
    const result = await this.plugins.installFromMarket('admin', this.admin(req).id, pluginId, body ?? {});
    if (!result.ok) throw new BadRequestException(result.message);
    this.auditPlugin(req, 'plugin_center:market_install', pluginId, {});
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/market/my/library')
  myMarketLibrary(@Req() req: any) {
    return this.plugins.ownedLibrary('admin', this.admin(req).id);
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/market/my/author-account')
  myAuthorAccount(@Req() req: any) {
    return { account: this.plugins.authorAccount('admin', this.admin(req).id) };
  }

  /* 平台市场运营（上架审核是平台职责，非管用户自用插件；system 权限） */

  @RequirePermission('system:read')
  @Get('plugin-market/review-queue')
  marketReviewQueue() {
    return { queue: this.plugins.marketReviewQueue(), market_config: this.plugins.marketConfig() };
  }

  @RequirePermission('system:write')
  @Post('plugin-market/versions/:versionId/review')
  marketReview(@Req() req: any, @Param('versionId') versionId: string, @Body() body: any) {
    const result = this.plugins.reviewMarketVersion(
      this.admin(req).id, versionId, String(body?.decision ?? ''), String(body?.note ?? ''),
    );
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:review', versionId, { decision: body?.decision });
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/:pluginId/revoke-version')
  marketRevoke(@Req() req: any, @Param('pluginId') pluginId: string, @Body() body: any) {
    const result = this.plugins.revokeMarketVersion(
      this.admin(req).id, pluginId, String(body?.version ?? ''), String(body?.reason ?? ''),
    );
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:revoke_version', pluginId, { version: body?.version });
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/:pluginId/status')
  marketStatus(@Req() req: any, @Param('pluginId') pluginId: string, @Body() body: any) {
    const result = this.plugins.setMarketListingStatus(
      this.admin(req).id, pluginId, String(body?.status ?? ''), String(body?.reason ?? ''),
    );
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:status', pluginId, { status: body?.status });
    return result;
  }

  @RequirePermission('system:read')
  @Get('plugin-market/reports')
  marketReports(@Query('status') status?: string) {
    const reports = this.plugins.marketReports(!status || status === 'all' ? '' : status === 'open' ? 'open' : status);
    return { reports, items: reports.map((r: any) => ({ ...r, id: r.report_id, reason_type: r.kind === 'infringement' ? 'copyright' : 'report', detail: r.reason, proof_ref: r.evidence })) };
  }

  @RequirePermission('system:write')
  @Post('plugin-market/reports/:reportId/decide')
  marketDecideReport(@Req() req: any, @Param('reportId') reportId: string, @Body() body: any) {
    const result = this.plugins.decideMarketReport(
      this.admin(req).id, reportId, String(body?.decision ?? ''), String(body?.note ?? ''),
    );
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:report_decide', reportId, { decision: body?.decision });
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/settle-authors')
  marketSettle(@Req() req: any, @Body() body: any) {
    const result = this.plugins.settlePluginAuthors(this.admin(req).id, body?.month || undefined);
    this.audit(req, 'plugin_market:settle_authors', body?.month ?? '', {});
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/member-pool/run')
  marketMemberPool(@Req() req: any, @Body() body: any) {
    const result = this.plugins.runPluginMemberPool(
      this.admin(req).id, body?.month || undefined,
      body?.pool_points != null ? Number(body.pool_points) : undefined,
    );
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:member_pool', body?.month ?? '', {});
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/plugins/:id/engines')
  async myEngines(@Req() req: any, @Param('id') id: string, @Query('refresh') refresh?: string) {
    const engines = await this.plugins.engines(id, refresh === '1' || refresh === 'true', this.admin(req).id, 'admin');
    if (engines === null) throw new NotFoundException(`插件不存在：${id}`);
    return { engines, observedAt: new Date().toISOString() };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/engines/:engineId/toggle')
  async toggleMyEngine(@Req() req: any, @Param('id') id: string, @Param('engineId') engineId: string, @Body() body: any) {
    const result = await this.plugins.setEngineEnabled(id, engineId, body?.enabled !== false, this.admin(req).id, 'admin');
    this.auditPlugin(req, 'plugin_center:engine_toggle', `${id}/${engineId}`, { enabled: body?.enabled !== false });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/engines/:engineId/models/:modelRowId/toggle')
  async toggleMyEngineModel(@Req() req: any, @Param('id') id: string, @Param('engineId') engineId: string, @Param('modelRowId') modelRowId: string, @Body() body: any) {
    const result = await this.plugins.setEngineModelEnabled(id, engineId, modelRowId, body?.enabled !== false, this.admin(req).id, 'admin');
    this.auditPlugin(req, 'plugin_center:model_toggle', `${id}/${engineId}/${modelRowId}`, { enabled: body?.enabled !== false });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/engines/:engineId/attach')
  async attachMyEngine(@Req() req: any, @Param('id') id: string, @Param('engineId') engineId: string, @Body() body: any) {
    const admin = this.admin(req);
    const engines = await this.plugins.engines(id, false, admin.id, 'admin');
    if (engines === null) throw new NotFoundException(`插件不存在：${id}`);
    const enabledModelIds = Array.isArray(body?.models) ? body.models.map(String) : null;
    const result = await this.models.attachEngine(engineId, '', enabledModelIds, admin.id, 'admin');
    this.auditPlugin(req, 'plugin_center:engine_attach', `${id}/${engineId}`, {
      added: (result as any)?.added, removed: (result as any)?.removed,
    });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/engines/:engineId/sync')
  async syncMyEngine(@Req() req: any, @Param('id') id: string, @Param('engineId') engineId: string) {
    const result = await this.models.syncGroup(`engine:${engineId}`, this.admin(req).id, 'admin');
    this.auditPlugin(req, 'plugin_center:engine_sync', `${id}/${engineId}`, {
      added: (result as any)?.added, removed: (result as any)?.removed,
    });
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/plugins/:id/engines/:engineId/detach-preview')
  async detachMyEnginePreview(@Req() req: any, @Param('engineId') engineId: string) {
    return this.models.detachPreview(`engine:${engineId}`, this.admin(req).id, 'admin');
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/engines/:engineId/detach')
  async detachMyEngine(@Req() req: any, @Param('id') id: string, @Param('engineId') engineId: string, @Body() body: any) {
    const result = await this.models.detachGroup(
      `engine:${engineId}`, this.admin(req).id, { clearPrefs: !!body?.clear_prefs }, 'admin',
    );
    this.auditPlugin(req, 'plugin_center:engine_detach', `${id}/${engineId}`, {
      removed_models: (result as any)?.removed_models,
      affected_routes: (result as any)?.affected_routes,
    });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/plugins/:id/detach-all')
  async detachAllMyEngines(@Req() req: any, @Param('id') id: string) {
    const result = await this.models.removeGroupsByPlugin(id, this.admin(req).id, 'admin');
    this.auditPlugin(req, 'plugin_center:detach_all', id, { ...result });
    return result;
  }

  /* ---- 我的模型：BYOK 供应商卡 + 桥接组 + 平台只读（镜像用户端 /my/models） ---- */

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/models/instances')
  async myModelInstances(@Req() req: any) {
    const admin = this.admin(req);
    const data = await this.models.myInstances(admin.id, 'admin');
    return { ...data, can_write: this.adminSvc.hasPermission(admin.id, 'my-plugins:write') };
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/models/instances')
  async createMyModelInstance(@Req() req: any, @Body() body: any) {
    const result: any = await this.models.createMyInstance(this.admin(req).id, body ?? {}, 'admin');
    this.auditPlugin(req, 'plugin_center:byok_create', String(result?.id ?? ''), {
      name: result?.name, template_slug: result?.template_slug, model_count: result?.model_count,
    });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Put('plugin-center/models/instances/:id')
  updateMyModelInstance(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const result: any = this.models.updateMyInstance(this.admin(req).id, id, body ?? {}, 'admin');
    this.auditPlugin(req, 'plugin_center:byok_update', id, {
      name: result?.name, model_count: result?.model_count,
      secret_replaced: !!String(body?.api_key ?? '').trim(),
    });
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/models/instances/:id/delete-preview')
  myModelInstanceDeletePreview(@Req() req: any, @Param('id') id: string) {
    return this.models.myInstanceDeletePreview(this.admin(req).id, id, 'admin');
  }

  @RequirePermission('my-plugins:write')
  @Delete('plugin-center/models/instances/:id')
  deleteMyModelInstance(@Req() req: any, @Param('id') id: string) {
    const result: any = this.models.deleteMyInstance(this.admin(req).id, id, 'admin');
    this.auditPlugin(req, 'plugin_center:byok_delete', id, {
      removed_models: result?.removed_models, affected_routes: result?.affected_routes,
    });
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/models/templates')
  myModelTemplates() {
    return this.models.providerTemplates();
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/models/detect-protocol')
  detectMyModelProtocol(@Req() req: any, @Body() body: any) {
    return this.models.detectProtocol(this.admin(req).id, body ?? {}, 'admin');
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/models/test')
  async testMyModelProvider(@Req() req: any, @Body() body: any) {
    const result: any = await this.models.testMyProvider(this.admin(req).id, body ?? {}, 'admin');
    this.auditPlugin(req, 'plugin_center:byok_test', String(body?.template_slug ?? body?.provider ?? 'custom'), {
      ok: result?.ok, model_id: body?.model_id ?? '',
    });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/models/discover')
  discoverMyModels(@Req() req: any, @Body() body: any) {
    return this.models.discoverMy(this.admin(req).id, body ?? {}, 'admin');
  }

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/models/instances/:id/probe')
  async probeMyModelInstance(@Req() req: any, @Param('id') id: string) {
    const result: any = await this.models.probeMyInstance(this.admin(req).id, id, 'admin');
    this.auditPlugin(req, 'plugin_center:byok_probe', id, { ok: result?.probe?.ok });
    return result;
  }

  /* ---- 我的模型展示开关（BYOK/桥接模型行）与个人场景路由 ---- */

  @RequirePermission('my-plugins:write')
  @Post('plugin-center/models/:modelRowId/toggle')
  toggleMyModel(@Req() req: any, @Param('modelRowId') modelRowId: string, @Body() body: any) {
    const admin = this.admin(req);
    // 桥接模型走引擎行内开关同一核心校验；BYOK 模型按本人实例行校验
    const detail = this.models.detail(modelRowId, admin.id, 'admin');
    if (detail.owner_type !== 'admin') {
      throw new BadRequestException('平台供给模型只读，不能在我的模型里开关');
    }
    const result = this.models.setMyModelEnabled(admin.id, modelRowId, body?.enabled !== false, 'admin');
    this.auditPlugin(req, 'plugin_center:model_toggle', modelRowId, { enabled: body?.enabled !== false });
    return result;
  }

  @RequirePermission('my-plugins:read')
  @Get('plugin-center/scene-routes')
  mySceneRoutes(@Req() req: any) {
    return { routes: this.models.adminSceneRoutes(this.admin(req).id) };
  }

  @RequirePermission('my-plugins:write')
  @Put('plugin-center/scene-routes')
  setMySceneRoute(@Req() req: any, @Body() body: any) {
    const admin = this.admin(req);
    const result = this.models.setSceneRoute('', body?.surface, body?.kind, body?.model_key ?? '', {
      ownerType: 'admin', ownerId: admin.id,
    });
    this.auditPlugin(req, 'plugin_center:scene_route', `${body?.surface}/${body?.kind}`, {
      model_key: body?.model_key ?? '',
    });
    return result;
  }

  @RequirePermission('my-plugins:write')
  @Delete('plugin-center/scene-routes/:surface/:kind')
  clearMySceneRoute(@Req() req: any, @Param('surface') surface: string, @Param('kind') kind: string) {
    const admin = this.admin(req);
    const result = this.models.setSceneRoute('', surface, kind, '', { ownerType: 'admin', ownerId: admin.id });
    this.auditPlugin(req, 'plugin_center:scene_route_clear', `${surface}/${kind}`);
    return result;
  }

  @RequirePermission('models:write')
  @Post('model-center/models')
  createModel(@Req() req: any, @Body() body: any) {
    const { reason: _r, ...rest } = body ?? {};
    const result = this.models.create('', rest);
    this.audit(req, 'models:create', String(result?.key ?? ''), { reason: body?.reason ?? '' });
    return result;
  }

  @RequirePermission('models:write')
  @Put('model-center/models/:id')
  updateModel(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const { reason: _r, ...rest } = body ?? {};
    const result = this.models.update(id, rest);
    this.audit(req, 'models:update', id, { reason: body?.reason ?? '', keys: Object.keys(rest) });
    return result;
  }

  @RequirePermission('models:write')
  @Delete('model-center/models/:id')
  removeModel(@Req() req: any, @Param('id') id: string, @Query('reason') reason?: string) {
    const result = this.models.remove(id);
    this.audit(req, 'models:delete', id, { reason: reason ?? '' });
    return result;
  }

  @RequirePermission('models:write')
  @Put('model-center/scene-routes')
  setSceneRoute(@Req() req: any, @Body() body: any) {
    const result = this.models.setSceneRoute('', body?.surface, body?.kind, body?.model_key ?? '');
    this.audit(req, 'models:scene_route', `${body?.surface}/${body?.kind}`, {
      reason: body?.reason ?? '',
      model_key: body?.model_key ?? '',
    });
    return result;
  }

  @RequirePermission('models:write')
  @Delete('model-center/scene-routes/:surface/:kind')
  clearSceneRoute(
    @Req() req: any,
    @Param('surface') surface: string,
    @Param('kind') kind: string,
    @Query('reason') reason?: string,
  ) {
    const result = this.models.setSceneRoute('', surface, kind, '');
    this.audit(req, 'models:scene_route_clear', `${surface}/${kind}`, { reason: reason ?? '' });
    return result;
  }

  @RequirePermission('models:write')
  @Post('model-center/scene-routes/batch')
  batchSceneRoutes(@Req() req: any, @Body() body: any) {
    const result = this.models.batchSetSceneRoutes('', body?.model_key, { surfaces: body?.surfaces });
    this.audit(req, 'models:scene_route_batch', String(body?.model_key ?? ''), { reason: body?.reason ?? '' });
    return result;
  }

  @RequirePermission('models:write')
  @Post('model-center/groups')
  attachGroup() {
    throw new GoneException('桥接组属本人：管理员请到我的插件接入，用户组后台不管');
  }

  @RequirePermission('models:write')
  @Post('model-center/groups/:key/sync')
  syncGroup() {
    throw new GoneException('桥接组属本人：同步请到我的插件/我的模型');
  }

  @RequirePermission('models:write')
  @Delete('model-center/groups/:key')
  removeGroup() {
    throw new GoneException('桥接组属本人：断开请到我的插件/我的模型，后台不删用户组');
  }

  /* ================= 技能中心 ================= */

  @RequirePermission('skills:read')
  @Get('skill-center')
  skillCenter() {
    return { skills: this.skills.adminList(), mounts: this.skills.mounts().filter((m) => this.skills.adminList().some((s) => s.id === m.skillId)), market: this.skills.market() };
  }

  @RequirePermission('skills:read')
  @Get('skill-center/inject-preview')
  skillInjectPreview(@Query('surface') surface?: string, @Query('ids') ids?: string) {
    const picked = String(ids ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const text = this.skills.injectPreview(surface ?? 'writing', picked);
    return { surface: surface ?? 'writing', picked, length: text.length, text };
  }

  @RequirePermission('skills:read')
  @Get('skill-center/:id')
  skillDetail(@Param('id') id: string) {
    return { skill: this.skills.detail(id) };
  }

  @RequirePermission('skills:write')
  @Post('skill-center/install-github')
  async installSkillGithub(@Req() req: any, @Body() body: any) {
    const result = await this.skills.installFromGithub(body ?? {});
    this.audit(req, 'skills:install_github', String(body?.repo ?? ''), { reason: body?.reason ?? '', ok: (result as any)?.ok });
    return result;
  }

  @RequirePermission('skills:write')
  @Post('skill-center/import/preview')
  @UseInterceptors(FilesInterceptor('files', 20, { limits: { fileSize: 640 * 1024 } }))
  importSkillPreview(
    @Req() req: any,
    @UploadedFiles() files: Array<{ originalname: string; buffer: Buffer; size: number }>,
  ) {
    const result = this.skillImports.preview(files ?? []);
    this.audit(req, 'skills:import_preview', (files ?? []).map((f) => f.originalname).join(','));
    return result;
  }

  @RequirePermission('skills:write')
  @Post('skill-center/import')
  importSkillCommit(@Req() req: any, @Body() body: any) {
    const result = this.skillImports.commit(body ?? {});
    this.audit(req, 'skills:import_commit', String(body?.token ?? ''), { reason: body?.reason ?? '', status: result?.status });
    return result;
  }

  @RequirePermission('skills:write')
  @Post('skill-center/:id/rename')
  renameSkill(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const before = this.skills.raw(id);
    const skill = this.skills.rename(id, body?.displayName);
    this.audit(req, 'skills:rename', id, {
      reason: body?.reason ?? '',
      from: before?.displayName ?? before?.name ?? '',
      to: skill?.displayName ?? skill?.name ?? '',
    });
    return { skill };
  }

  @RequirePermission('skills:write')
  @Post('skill-center/:id/update')
  updateSkill(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const skill = this.skills.update(id, {
      displayName: body?.displayName,
      description: body?.description,
      body: body?.body,
    });
    this.audit(req, 'skills:update', id, { reason: body?.reason ?? '' });
    return { skill };
  }

  @RequirePermission('skills:write')
  @Post('skill-center/:id/enable')
  enableSkill(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const skill = this.skills.setEnabled(id, true);
    this.audit(req, 'skills:enable', id, { reason: body?.reason ?? '' });
    return { skill };
  }

  @RequirePermission('skills:write')
  @Post('skill-center/:id/disable')
  disableSkill(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const skill = this.skills.setEnabled(id, false);
    this.audit(req, 'skills:disable', id, { reason: body?.reason ?? '' });
    return { skill };
  }

  @RequirePermission('skills:write')
  @Post('skill-center/:id/mount')
  mountSkill(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const skill = this.skills.setMount(id, body?.surface, body?.enabled !== false);
    this.audit(req, 'skills:mount', id, { reason: body?.reason ?? '', surface: body?.surface, enabled: body?.enabled !== false });
    return { skill };
  }

  @RequirePermission('skills:write')
  @Delete('skill-center/:id')
  removeSkill(@Req() req: any, @Param('id') id: string, @Query('reason') reason?: string) {
    const skill = this.skills.remove(id);
    this.audit(req, 'skills:uninstall', id, { reason: reason ?? '' });
    return { skill };
  }

  /* 插件中心已回用户端（2026-12-23 定版）：管理端不管插件，
   * 无插件配置/上下架/管控接口；用户在用户端插件中心自行安装回连。 */

  /* ================= 任务中心 ================= */

  @RequirePermission('tasks:read')
  @Get('task-center')
  taskCenter(@Query() query: any) {
    return this.jobs.adminList(query ?? {});
  }

  @RequirePermission('tasks:read')
  @Get('task-center/:id')
  taskDetail(@Param('id') id: string) {
    return this.jobs.detail(id);
  }

  @RequirePermission('tasks:write')
  @Post('task-center/:id/cancel')
  cancelTask(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const reason = this.requireReason(body);
    const result = this.jobs.cancel(id);
    this.audit(req, 'tasks:cancel', id, { reason });
    return result;
  }

  // ── 前端契约别名（usePluginMarketAdmin） ──
  @RequirePermission('system:read')
  @Get('plugin-market/reviews')
  pluginMarketReviews(@Query('status') status?: string) {
    // status=pending 为审核队列；approved/rejected/all 暂只回待审并明示（历史版本在 products.versions）
    const queue = this.plugins.marketReviewQueue();
    return { items: queue.map((i: any) => ({
      ...i, id: i.version_id, plugin_name: i.name,
      author_label: i.author_name, runtime_kind: i.manifest?.entry?.kind ?? 'declarative',
      category: i.manifest?.category, summary: i.manifest?.description,
      permissions: i.permissions_declared ?? [],
      paid_review: (i.price_types ?? []).some((t: string) => t !== 'free'),
      status: 'pending',
    })), requested_status: status ?? 'pending' };
  }

  @RequirePermission('system:write')
  @Post('plugin-market/reviews/:versionId/approve')
  pluginMarketApprove(@Req() req: any, @Param('versionId') versionId: string, @Body() body: any) {
    const result = this.plugins.reviewMarketVersion(this.admin(req).id, versionId, 'approve', String(body?.note ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:review', versionId, { decision: 'approve' });
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/reviews/:versionId/reject')
  pluginMarketReject(@Req() req: any, @Param('versionId') versionId: string, @Body() body: any) {
    const result = this.plugins.reviewMarketVersion(this.admin(req).id, versionId, 'reject', String(body?.reason ?? body?.note ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:review', versionId, { decision: 'reject' });
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/reports/:reportId/resolve')
  pluginMarketResolve(@Req() req: any, @Param('reportId') reportId: string, @Body() body: any) {
    const map: Record<string, string> = { dismiss: 'reject', takedown: 'ban', restore: 'restore', freeze_earnings: 'freeze' };
    const result = this.plugins.decideMarketReport(this.admin(req).id, reportId, map[body?.action] ?? String(body?.action ?? ''), String(body?.note ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:report_decide', reportId, { action: body?.action });
    return result;
  }

  @RequirePermission('system:read')
  @Get('plugin-market/products')
  pluginMarketProducts() { return this.plugins.adminMarketProducts(); }

  @RequirePermission('system:write')
  @Post('plugin-market/products/:pluginId/takedown')
  pluginMarketTakedown(@Req() req: any, @Param('pluginId') pluginId: string, @Body() body: any) {
    const result = this.plugins.setMarketListingStatus(this.admin(req).id, pluginId, 'delisted', String(body?.reason ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:takedown', pluginId, { emergency: !!body?.emergency });
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/products/:pluginId/restore')
  pluginMarketRestore(@Req() req: any, @Param('pluginId') pluginId: string, @Body() body: any) {
    const result = this.plugins.setMarketListingStatus(this.admin(req).id, pluginId, 'approved', String(body?.note ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:restore', pluginId, {});
    return result;
  }

  @RequirePermission('system:write')
  @Post('plugin-market/products/:pluginId/versions/:version/revoke')
  pluginMarketRevokeByVersion(@Req() req: any, @Param('pluginId') pluginId: string, @Param('version') version: string, @Body() body: any) {
    const result = this.plugins.revokeMarketVersion(this.admin(req).id, pluginId, version, String(body?.reason ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    this.audit(req, 'plugin_market:revoke_version', pluginId, { version });
    return result;
  }

  @RequirePermission('system:read')
  @Get('plugin-market/settlements')
  pluginMarketSettlements() { return this.plugins.adminMarketSettlements(); }
}
