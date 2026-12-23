import {
  BadRequestException,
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
    return {
      models: this.models.list(''),
      groups: await this.models.groups(''),
      routes: this.models.sceneRoutes(''),
    };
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
  attachGroup(@Req() req: any, @Body() body: any) {
    const enabled = Array.isArray(body?.models) ? body.models.map((m: any) => String(m)) : null;
    this.audit(req, 'models:group_attach', String(body?.engine ?? ''), { reason: body?.reason ?? '' });
    return this.models.attachEngine(String(body?.engine ?? '').trim(), '', enabled);
  }

  @RequirePermission('models:write')
  @Post('model-center/groups/:key/sync')
  syncGroup(@Req() req: any, @Param('key') key: string, @Body() body: any) {
    this.audit(req, 'models:group_sync', key, { reason: body?.reason ?? '' });
    return this.models.syncGroup(key);
  }

  @RequirePermission('models:write')
  @Delete('model-center/groups/:key')
  removeGroup(@Req() req: any, @Param('key') key: string, @Query('reason') reason?: string) {
    const result = this.models.removeGroup(key);
    this.audit(req, 'models:group_delete', key, { reason: reason ?? '' });
    return result;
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
}
